import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";

// A session-bound Postgres transport double: no database credentials or external service.
let database;
class TestClient extends EventEmitter {
  neonConfig = {};
  constructor() { super(); this.db = database; this.db.clients.add(this); }
  async connect() { await this.db.holdConnect?.(); }
  async end() {
    this.db.clients.delete(this);
    for (const [key, owner] of this.db.locks) if (owner === this) this.db.locks.delete(key);
    this.emit("end");
  }
  async query(sql, args = []) {
    if (sql.startsWith("CREATE TABLE")) return { rows: [] };
    if (sql.startsWith("LISTEN")) { this.channel = sql.slice(7); return { rows: [] }; }
    if (sql.includes("pg_try_advisory_lock")) {
      const owner = this.db.locks.get(args[1]);
      if (!owner || owner === this) { this.db.locks.set(args[1], this); return { rows: [{ acquired: true }] }; }
      return { rows: [{ acquired: false }] };
    }
    if (sql.includes("pg_advisory_unlock")) { if (this.db.locks.get(args[1]) === this) this.db.locks.delete(args[1]); return { rows: [] }; }
    if (sql.startsWith("SELECT replica")) { const replica = this.db.saved.get(`${args[0]}:${args[1]}`); return { rows: replica ? [{ replica: structuredClone(replica) }] : [] }; }
    if (sql.startsWith("INSERT INTO")) {
      await this.db.holdCheckpoint?.();
      this.db.saved.set(`${args[0]}:${args[1]}`, JSON.parse(args[2])); return { rows: [] };
    }
    if (sql.includes("pg_notify")) {
      let payloads, envelopes = [];
      if (sql.includes("jsonb_array_elements_text")) {
        payloads = JSON.parse(args[1]);
        envelopes = JSON.parse(Buffer.from(payloads.map((payload) => JSON.parse(payload).data).join(""), "base64").toString());
      } else payloads = [args[1]];
      if (!this.db.drop?.(envelopes)) for (const client of this.db.clients) if (client.channel === args[0]) {
        for (const payload of payloads) queueMicrotask(() => client.emit("notification", { payload }));
      }
      return { rows: [] };
    }
    throw new Error(`Unhandled test query: ${sql}`);
  }
}
globalThis.__loungeTestClient = TestClient;
const output = resolve(".svelte-kit/lounge-tests/bundle.mjs");
await mkdir(resolve(".svelte-kit/lounge-tests"), { recursive: true });
await build({
  stdin: { contents: `export { MemoryLounge } from './src/lib/server/lounge/memory'; export { LoungeRelay } from './src/lib/server/lounge/relay'; export { LoungeSocket } from './src/lib/client/loungeSocket'; export { attachLoungeSockets } from './src/lib/server/lounge/socket'; export { diffLounge, mergeLounge } from './src/lib/lounge/protocol';`, resolveDir: process.cwd() },
  outfile: output, bundle: true, platform: "node", format: "esm", packages: "external",
  alias: { $lib: resolve("src/lib") },
  plugins: [{ name: "test-database", setup(plugin) {
    plugin.onResolve({ filter: /^@neondatabase\/serverless$/ }, () => ({ path: "neon", namespace: "test" }));
    plugin.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export const Client = globalThis.__loungeTestClient; export const neon = () => { throw new Error('Unexpected HTTP database write in transport test'); };" }));
  } }]
});
const { MemoryLounge, LoungeRelay, LoungeSocket, attachLoungeSockets, diffLounge, mergeLounge } = await import(pathToFileURL(output).href);
delete globalThis.__loungeTestClient;
const input = (nickname = "테스터") => ({ channelId: "1", nickname, color: "#4778d8" });
const token = "a".repeat(64);
const drain = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

function relays(t) {
  database = { clients: new Set(), locks: new Map(), saved: new Map() };
  const instances = [];
  t.after(async () => { for (const relay of instances) await relay.close(); });
  return () => {
    const relay = new LoungeRelay("postgresql://test:dummy@localhost/test", "test-scope", () => {}, () => {});
    instances.push(relay); return relay;
  };
}

test("lost join responses reuse the same session, also after checkpoint restore", () => {
  const room = new MemoryLounge("1");
  const joined = room.join(input(), token);
  const restored = new MemoryLounge("1", room.replica());
  const retry = restored.join(input(), token);
  assert.deepEqual(retry.session, joined.session);
  assert.equal(retry.snapshot.players.length, 1);
  assert.equal("tokenHash" in retry.snapshot.players[0], false);
  assert.throws(() => room.join(input(), "short"), { status: 400 });
});

test("replayed actions and moves do not run twice", () => {
  const room = new MemoryLounge("1");
  const { session } = room.join(input());
  const command = { type: "chat", text: "안녕하세요", commandId: crypto.randomUUID() };
  room.command(session, command); const revision = room.revision;
  room.command(session, command);
  assert.equal(room.revision, revision); assert.equal(room.state.messages.length, 1);
  const move = { type: "move", x: 1100, y: 1200, commandId: crypto.randomUUID() };
  room.command(session, move); const path = room.snapshot().players[0].move;
  room.command(session, move); assert.deepEqual(room.snapshot().players[0].move, path);
  for (let i = 0; i < 140; i += 1) room.command(session, { ...move, commandId: crypto.randomUUID() });
  room.command(session, command);
  assert.equal(room.state.messages.length, 1, "movement must not evict action retry history");
  assert.equal("lastMoveCommandId" in room.snapshot().players[0], false);
});

test("idle maintenance skips room clones but still expires timed state", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const room = new MemoryLounge("1"); room.join(input());
  const mutation = t.mock.method(room, "mutate");
  room.tick();
  t.mock.timers.tick(100);
  for (let i = 0; i < 100; i += 1) room.tick();
  assert.equal(mutation.mock.callCount(), 1);
  t.mock.timers.tick(45001); room.tick();
  assert.equal(room.state.players.length, 0);
});

test("patches require the exact room, epoch, and baseline", () => {
  const room = new MemoryLounge("1"); const { session, snapshot: before } = room.join(input());
  const after = room.command(session, { type: "chat", text: "반가워요", commandId: crypto.randomUUID() });
  const patch = diffLounge(before, after);
  assert.deepEqual(mergeLounge(before, patch), after);
  assert.equal(mergeLounge(before, { ...patch, baseRevision: 0 }), before);
  assert.equal(mergeLounge(before, { ...patch, channelId: "2" }), before);
  assert.equal(mergeLounge(before, { ...patch, epoch: "other" }), before);
});

test("a dropped inter-instance request is retransmitted", async (t) => {
  const create = relays(t), leader = create(), follower = create();
  await leader.run({ op: "join", input: input("주인") });
  await follower.ready(); await delay(20);
  let dropped = false;
  database.drop = (envelopes) => {
    if (!dropped && envelopes.some((entry) => entry.kind === "request")) { dropped = true; return true; }
    return false;
  };
  const result = await follower.run({ op: "join", input: input("손님"), token });
  assert.equal(dropped, true); assert.equal(result.snapshot.players.length, 2);
});

test("a dropped result reuses the reply without duplicating even a legacy join", async (t) => {
  const create = relays(t), leader = create(), follower = create();
  await leader.run({ op: "join", input: input("주인") });
  await follower.ready(); await delay(20);
  let dropped = false;
  database.drop = (envelopes) => {
    if (!dropped && envelopes.some((entry) => entry.kind === "result")) { dropped = true; return true; }
    return false;
  };
  const result = await follower.run({ op: "join", input: input("손님") });
  assert.equal(dropped, true); assert.equal(result.snapshot.players.length, 2);
  assert.equal(leader.rooms.get("1").state.players.length, 2);
});

test("a request survives a leader release between claim and notification", async (t) => {
  const create = relays(t), leader = create(), follower = create();
  await leader.run({ op: "join", input: input("주인") });
  await follower.ready(); await delay(20);
  let release;
  database.drop = (envelopes) => {
    if (!release && envelopes.some((entry) => entry.kind === "request")) { release = leader.release("1"); return true; }
    return false;
  };
  const result = await follower.run({ op: "join", input: input("손님"), token });
  await release;
  assert.equal(result.snapshot.players.length, 2);
  assert.equal(follower.rooms.get("1").state.players.length, 2);
});

test("commands wait for an in-progress checkpoint and lock release", async (t) => {
  const create = relays(t), relay = create();
  const { session } = await relay.run({ op: "join", input: input() });
  let unblock;
  database.holdCheckpoint = () => new Promise((resolve) => { unblock = resolve; });
  const release = relay.release("1"); await drain();
  const command = relay.run({ op: "command", session, command: { type: "chat", text: "보존해요", commandId: crypto.randomUUID() } });
  await drain(); assert.equal(relay.rooms.get("1").state.messages.length, 0);
  database.holdCheckpoint = null; unblock(); await release;
  const result = await command;
  assert.equal(result.messages.length, 1);
});

test("closing a relay during database connection does not leave a live client behind", async (t) => {
  const relay = relays(t)();
  let unblock;
  database.holdConnect = () => new Promise((resolve) => { unblock = resolve; });
  const opening = relay.ready(); await drain();
  await relay.close(); unblock();
  await assert.rejects(opening, { status: 503 });
  assert.equal(database.clients.size, 0);
});

test("a stalled reward write cannot hold the database session open after relay shutdown", async (t) => {
  const relay = relays(t)();
  await relay.run({ op: "join", input: input(), token });
  let finish;
  relay.rewardWrites.set("1", new Promise((resolve) => { finish = resolve; }));
  t.after(() => finish());
  const closing = relay.close(); await drain();
  assert.equal(database.clients.size, 0);
  assert.equal(database.locks.size, 0);
  finish(); await closing;
});

class ServerSocket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames = [];
  send(data) { this.frames.push(JSON.parse(data)); }
  ping() { this.emit("pong"); }
  close(code, reason) { if (this.readyState === 3) return; this.readyState = 3; this.code = code; this.reason = reason; this.emit("close"); }
  terminate() { this.close(1006); }
  request(operation) { const id = crypto.randomUUID(); this.emit("message", Buffer.from(JSON.stringify({ ...operation, id })), false); return id; }
}
const until = async (condition) => {
  for (let i = 0; i < 200 && !condition(); i++) await delay(5);
  assert.ok(condition(), "Socket operation did not finish");
};

test("scheduled refresh drains commands and saves the room before closing its last socket", async (t) => {
  relays(t);
  const server = new EventEmitter();
  const originalTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => originalTimeout(callback, ms >= 240000 && ms <= 255000 ? 30 : ms, ...args));
  const wss = attachLoungeSockets(server, { databaseUrl: "postgresql://test:dummy@localhost/test", scope: "test-scope", secret: "test" });
  const socket = new ServerSocket();
  let finishCommand, finishCheckpoint;
  const run = LoungeRelay.prototype.run;
  t.mock.method(LoungeRelay.prototype, "run", async function (operation) {
    if (operation.op === "command") await new Promise((resolve) => { finishCommand = resolve; });
    return run.call(this, operation);
  });
  t.after(async () => { finishCommand?.(); finishCheckpoint?.(); database.holdCheckpoint = null; socket.terminate(); server.emit("close"); await drain(); });
  wss.emit("connection", socket);
  const joinId = socket.request({ op: "join", input: input(), token });
  await until(() => socket.frames.some((frame) => frame.id === joinId));
  const { session } = socket.frames.find((frame) => frame.id === joinId).result;
  socket.request({ op: "command", command: { type: "chat", text: "연결을 이어가요", commandId: crypto.randomUUID() } });
  await until(() => finishCommand);
  database.holdCheckpoint = () => new Promise((resolve) => { finishCheckpoint = resolve; });
  await delay(50);
  assert.equal(socket.readyState, 1, "An executing command must finish before refresh closes the socket");
  finishCommand(); await until(() => finishCheckpoint);
  assert.equal(socket.readyState, 1, "The last invocation must stay open until its checkpoint is saved");
  database.holdCheckpoint = null; finishCheckpoint();
  await until(() => socket.readyState === 3);
  assert.equal(socket.code, 1012); assert.equal(socket.reason, "refresh");
  assert.equal(database.locks.size, 0);
  const restored = new LoungeRelay("postgresql://test:dummy@localhost/test", "test-scope", () => {}, () => {});
  t.after(() => restored.close());
  const snapshot = await restored.run({ op: "resume", session });
  assert.equal(snapshot.players.length, 1);
  assert.equal(snapshot.messages.at(-1).text, "연결을 이어가요");
});

test("new connections get a fresh relay even while failed sockets are still closing", async (t) => {
  relays(t);
  const server = new EventEmitter();
  const wss = attachLoungeSockets(server, { databaseUrl: "postgresql://test:dummy@localhost/test", scope: "test-scope", secret: "test" });
  const first = new ServerSocket(), second = new ServerSocket();
  t.mock.method(console, "warn", () => {});
  t.after(async () => { ServerSocket.prototype.close.call(first, 1006); second.terminate(); server.emit("close"); await drain(); });
  first.close = () => { first.readyState = 2; };
  wss.emit("connection", first);
  const firstId = first.request({ op: "channels" });
  await until(() => first.frames.some((frame) => frame.id === firstId));
  [...database.clients][0].emit("error", new Error("simulated connection reset"));
  assert.equal(first.readyState, 2);
  wss.emit("connection", second);
  const secondId = second.request({ op: "channels" });
  await until(() => second.frames.some((frame) => frame.id === secondId));
  assert.equal(second.frames.find((frame) => frame.id === secondId).type, "result");
  assert.equal(database.clients.size, 1);
});

function browser(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const room = new MemoryLounge("1"); const sockets = []; let intercept;
  class Socket {
    static OPEN = 1;
    readyState = 0;
    constructor() { sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    frame(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code }); }
    send(data) {
      const request = JSON.parse(data);
      if (intercept?.(this, request)) return;
      if (request.op === "ping") { this.frame({ type: "pong", serverNow: Date.now(), sentAt: request.sentAt }); return; }
      try {
        if (request.op === "join") this.frame({ type: "result", id: request.id, result: room.join(request.input, request.token) });
        else if (request.op === "resume") this.frame({ type: "result", id: request.id, result: room.read(request.session) });
        else if (request.op === "channels") this.frame({ type: "result", id: request.id, result: { channels: [] } });
        else {
          const snapshot = request.op === "command" ? room.command(request.session, request.command) : room.touch(request.session, request.activity);
          this.frame({ type: "snapshot", snapshot }); this.frame({ type: "ack", id: request.id, serverNow: Date.now() });
        }
      } catch (error) { this.frame({ type: "error", id: request.id, status: error.status, message: error.message }); }
    }
  }
  const globals = { WebSocket: Socket, location: { href: "https://example.test/lounge", protocol: "https:" }, fetch: async () => ({ ok: true, json: async () => ({ ticket: "test" }) }), requestAnimationFrame: (fn) => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; });
  }
  const client = new LoungeSocket();
  t.after(() => client.expire("test cleanup"));
  return { client, room, sockets, intercept: (fn) => { intercept = fn; } };
}

test("client retries a lost join response with the same secret and one player", async (t) => {
  const b = browser(t); let firstSession;
  b.intercept((socket, request) => {
    if (request.op === "join" && !firstSession) { firstSession = b.room.join(request.input, request.token).session; socket.close(1006); return true; }
  });
  const joined = await b.client.join(input());
  assert.deepEqual(joined.session, firstSession); assert.equal(b.room.state.players.length, 1);
  assert.equal(b.sockets.length, 2);
});

test("client retries an applied action after losing its acknowledgement only once", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input()); let lost = false;
  b.intercept((socket, request) => {
    if (request.op === "command" && !lost) { lost = true; b.room.command(session, request.command); socket.close(1006); return true; }
  });
  const result = await b.client.command(session, { type: "chat", text: "한 번만", commandId: crypto.randomUUID() });
  assert.equal(result.messages.length, 1); assert.equal(b.room.state.messages.length, 1);
});

test("manual retry after two lost join replies still recovers the original player", async (t) => {
  const b = browser(t); let dropped = 0; let original;
  b.intercept((socket, request) => {
    if (request.op === "join" && dropped < 2) {
      original = b.room.join(request.input, request.token).session; dropped++;
      socket.close(1006); return true;
    }
  });
  await assert.rejects(b.client.join(input()), { status: 503 });
  const retried = await b.client.join(input());
  assert.deepEqual(retried.session, original); assert.equal(b.room.state.players.length, 1);
});

test("abandoning the entrance closes its idle socket", async (t) => {
  const b = browser(t); await b.client.channels();
  b.client.disconnectIdle();
  assert.equal(b.sockets[0].readyState, 3); assert.equal(b.client.pending.size, 0);
});

test("silent open sockets are detected and resumed", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input());
  const statuses = [];
  b.client.subscribe({ onState() {}, onClock() {}, onExpired() {}, onStatus: (status) => statuses.push(status) });
  b.intercept((socket) => socket === b.sockets[0]);
  for (let i = 0; i < 3; i += 1) { t.mock.timers.tick(10000); await drain(); }
  assert.equal(b.sockets[0].readyState, 3);
  t.mock.timers.tick(1000); await drain();
  assert.equal(b.sockets.length, 2); assert.equal(statuses.at(-1), "connected");
  assert.ok(statuses.includes("reconnecting")); assert.equal((await b.client.resume(session)).players.length, 1);
});

test("waking during a stalled reconnect cancels the old attempt and resumes on a fresh socket", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input());
  const fetchTicket = globalThis.fetch;
  let blockedSignal, calls = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (++calls !== 1) return fetchTicket(url, init);
    blockedSignal = init.signal;
    return new Promise((_resolve, reject) => blockedSignal.addEventListener("abort", () => reject(blockedSignal.reason), { once: true }));
  });
  b.sockets[0].close(1006);
  t.mock.timers.tick(30000); await drain();
  assert.ok(blockedSignal);
  b.client.wake(); await drain();
  assert.equal(blockedSignal.aborted, true);
  t.mock.timers.tick(1000); await drain();
  assert.equal(b.sockets.length, 2);
  assert.equal((await b.client.resume(session)).players.length, 1);
});

test("a late failure from an abandoned attempt cannot put a recovered client back into reconnecting", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input());
  const statuses = [];
  b.client.subscribe({ onState() {}, onClock() {}, onExpired() {}, onStatus: (status) => statuses.push(status) });
  const fetchTicket = globalThis.fetch;
  let failOldAttempt, calls = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (++calls !== 1) return fetchTicket(url, init);
    return new Promise((_resolve, reject) => { failOldAttempt = reject; });
  });
  b.sockets[0].close(1006);
  t.mock.timers.tick(30000); await drain();
  b.client.wake();
  t.mock.timers.tick(1000); await drain();
  assert.equal(statuses.at(-1), "connected");
  failOldAttempt(new Error("late ticket failure")); await drain();
  assert.equal(statuses.at(-1), "connected");
  const result = await b.client.command(session, { type: "move", x: 1100, y: 1200, commandId: crypto.randomUUID() });
  assert.equal(result.players[0].id, session.playerId);
});

test("repeated planned refreshes pause actions and return to the same player and inventory", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input());
  const statuses = [];
  b.client.subscribe({ onState() {}, onClock() {}, onExpired() {}, onStatus: (status) => statuses.push(status) });
  const player = b.room.state.players[0];
  player.inventory.push({ id: "kept-food", kind: "rice", createdAt: Date.now() });
  for (let i = 0; i < 3; i++) {
    const socket = b.sockets.at(-1);
    socket.frame({ type: "refresh" });
    assert.equal(statuses.at(-1), "reconnecting");
    await assert.rejects(b.client.command(session, { type: "move", x: 1100, y: 1200, commandId: crypto.randomUUID() }), { status: 503 });
    socket.close(1012);
    t.mock.timers.tick(1000); await drain();
    assert.equal(statuses.at(-1), "connected");
    const snapshot = await b.client.resume(session);
    assert.equal(snapshot.players.length, 1);
    assert.equal(snapshot.players[0].id, session.playerId);
    assert.equal(snapshot.players[0].inventory[0].id, "kept-food");
  }
  assert.equal(b.sockets.length, 4);
});

test("a missing delta forces full resynchronization", async (t) => {
  const b = browser(t); const joined = await b.client.join(input());
  const next = b.room.command(joined.session, { type: "chat", text: "복구", commandId: crypto.randomUUID() });
  b.sockets[0].frame({ type: "patch", patch: { ...diffLounge(joined.snapshot, next), baseRevision: -1 } });
  assert.equal(b.sockets[0].readyState, 3);
  t.mock.timers.tick(1000); await drain();
  assert.equal((await b.client.resume(joined.session)).messages.length, 1);
});

test("aborted channel requests clean up without cancelling the active session", async (t) => {
  const b = browser(t); const { session } = await b.client.join(input());
  b.intercept((_socket, request) => request.op === "channels");
  const controller = new AbortController(); const channels = b.client.channels(controller.signal);
  await drain(); controller.abort();
  await assert.rejects(channels, { name: "AbortError" });
  assert.equal(b.client.pending.size, 0); assert.equal(b.sockets[0].readyState, 1);
  assert.equal((await b.client.resume(session)).players.length, 1);
});

test("an expired client can enter again and publish connected status", async (t) => {
  const b = browser(t); await b.client.join(input());
  b.sockets[0].frame({ type: "error", status: 401, message: "만료" });
  const statuses = [];
  b.client.subscribe({ onState() {}, onClock() {}, onExpired() {}, onStatus: (status) => statuses.push(status) });
  const joined = await b.client.join(input("다시입장"));
  assert.ok(joined.session); assert.equal(statuses.at(-1), "connected");
});
