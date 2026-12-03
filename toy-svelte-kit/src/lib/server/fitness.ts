import { NeonDbError } from "@neondatabase/serverless";
import { error } from "@sveltejs/kit";
import { randomUUID } from "node:crypto";
import type {
	FitnessAuthor, FitnessAuthorOption, FitnessRecord, FitnessRecordSaveRequest, FitnessSchedule, FitnessWeeklySchedule
} from "$lib";
import { getNeonSql } from "$lib/server/neon";

const legacyMemoId = "00000000-0000-0000-0000-000000000000";
const everyoneAuthor = "모두";
const seoulDateFormatter = new Intl.DateTimeFormat("en", {
	timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit"
});
const weekdayFormatter = new Intl.DateTimeFormat("ko-KR", { timeZone: "UTC", weekday: "long" });
let fitnessTableReady: Promise<void> | null = null;

async function prepareTables() {
	const sql = getNeonSql();
	await sql.transaction([
		sql`SELECT pg_advisory_xact_lock(hashtext('fitness_memos_schema'))`,
		sql`
			CREATE TABLE IF NOT EXISTS fitness_records (
				date DATE PRIMARY KEY,
				is_unavailable BOOLEAN NOT NULL DEFAULT FALSE,
				is_available BOOLEAN NOT NULL DEFAULT FALSE,
				memo TEXT NOT NULL DEFAULT '',
				created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
				updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
			)
		`,
		sql`
			ALTER TABLE fitness_records
				ADD COLUMN IF NOT EXISTS is_unavailable BOOLEAN NOT NULL DEFAULT FALSE,
				ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT FALSE
		`,
		sql`
			CREATE TABLE IF NOT EXISTS fitness_authors (
				id UUID PRIMARY KEY,
				name TEXT NOT NULL,
				nickname TEXT NOT NULL UNIQUE CHECK (nickname <> '모두'),
				telegram_id TEXT NOT NULL UNIQUE
			)
		`,
		sql`
			CREATE TABLE IF NOT EXISTS fitness_memos (
				date DATE NOT NULL REFERENCES fitness_records(date) ON DELETE CASCADE,
				id UUID NOT NULL,
				entry_order BIGINT GENERATED ALWAYS AS IDENTITY,
				author TEXT NOT NULL DEFAULT '',
				body TEXT NOT NULL,
				revision INTEGER NOT NULL DEFAULT 1,
				PRIMARY KEY (date, id)
			)
		`,
		sql`
			ALTER TABLE fitness_memos
				ADD COLUMN IF NOT EXISTS author_id UUID REFERENCES fitness_authors(id)
		`,
		// One legacy entry per date. Keep the original text, including its line breaks.
		sql`
			INSERT INTO fitness_memos (date, id, body)
			SELECT r.date, ${legacyMemoId}::uuid, r.memo
			FROM fitness_records r
			WHERE r.memo <> '' AND NOT EXISTS (
				SELECT 1 FROM fitness_memos m WHERE m.date = r.date AND m.id = ${legacyMemoId}::uuid
			)
			ON CONFLICT (date, id) DO NOTHING
		`
	]);
}

function ensureFitnessTable() {
	return fitnessTableReady ??= prepareTables().catch((cause) => {
		fitnessTableReady = null;
		throw cause;
	});
}

export function normalizeFitnessTelegramId(value: string): string | null {
	const id = value.trim();
	return /^[1-9][0-9]{0,15}$/.test(id) ? id : null;
}

export async function listFitnessAuthors(): Promise<FitnessAuthor[]> {
	await ensureFitnessTable();
	const sql = getNeonSql();
	return await sql`
		SELECT id, name, nickname, telegram_id AS "telegramId"
		FROM fitness_authors ORDER BY nickname
	` as FitnessAuthor[];
}

export async function listFitnessAuthorOptions(): Promise<FitnessAuthorOption[]> {
	await ensureFitnessTable();
	const sql = getNeonSql();
	return await sql`SELECT id, nickname FROM fitness_authors ORDER BY nickname` as FitnessAuthorOption[];
}

function validateFitnessAuthor(input: Omit<FitnessAuthor, "id">) {
	const name = input.name.trim();
	const nickname = input.nickname.trim();
	const telegramId = normalizeFitnessTelegramId(input.telegramId);
	if (!name || name.length > 80 || !nickname || nickname.length > 40 || nickname === everyoneAuthor) {
		error(400, "이름과 별명을 확인해 주세요. ‘모두’는 기본 작성자입니다.");
	}
	if (!telegramId) error(400, "텔레그램 사용자 ID를 숫자로 입력해 주세요.");
	return { name, nickname, telegramId };
}

export async function addFitnessAuthor(input: Omit<FitnessAuthor, "id">) {
	const { name, nickname, telegramId } = validateFitnessAuthor(input);
	await ensureFitnessTable();
	const sql = getNeonSql();
	const inserted = await sql`
		INSERT INTO fitness_authors (id, name, nickname, telegram_id)
		VALUES (${randomUUID()}, ${name}, ${nickname}, ${telegramId})
		ON CONFLICT DO NOTHING
		RETURNING id
	`;
	if (!inserted.length) error(409, "이미 등록된 별명 또는 텔레그램 ID입니다.");
}

export async function updateFitnessAuthor(id: string, input: Omit<FitnessAuthor, "id">) {
	if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) error(400, "수정할 작성자를 선택해 주세요.");
	const { name, nickname, telegramId } = validateFitnessAuthor(input);
	await ensureFitnessTable();
	const sql = getNeonSql();
	try {
		const updated = await sql`
			UPDATE fitness_authors
			SET name = ${name}, nickname = ${nickname}, telegram_id = ${telegramId}
			WHERE id = ${id}
			RETURNING id
		`;
		if (!updated.length) error(404, "작성자를 찾을 수 없습니다.");
	} catch (cause) {
		if (cause instanceof NeonDbError && cause.code === "23505") error(409, "이미 등록된 별명 또는 텔레그램 ID입니다.");
		throw cause;
	}
}

export async function listFitnessRecords(): Promise<FitnessRecord[]> {
	await ensureFitnessTable();
	const sql = getNeonSql();
	const rows = await sql`
		SELECT r.date::text AS date, r.is_available AS "isAvailable", r.is_unavailable AS "isUnavailable",
			COALESCE(jsonb_agg(jsonb_build_object(
				'id', m.id, 'author', COALESCE(a.nickname, m.author), 'authorId', m.author_id, 'body', m.body, 'revision', m.revision
			) ORDER BY m.entry_order) FILTER (WHERE m.id IS NOT NULL), '[]'::jsonb) AS memos
		FROM fitness_records r LEFT JOIN fitness_memos m ON m.date = r.date
		LEFT JOIN fitness_authors a ON a.id = m.author_id
		GROUP BY r.date
		ORDER BY r.date
	` as Omit<FitnessRecord, "memo">[];
	return rows.map((record) => ({
		...record,
		memo: record.memos.map((entry) => entry.body).join("\n")
	}));
}

async function queryFitnessSchedules(
	latest: boolean, telegramId?: string, week?: Pick<FitnessWeeklySchedule, "weekStart" | "weekEnd">
): Promise<FitnessSchedule[]> {
	await ensureFitnessTable();
	const sql = getNeonSql();
	const authorFilter = telegramId === undefined
		? sql``
		: sql`AND m.author_id = (SELECT id FROM fitness_authors WHERE telegram_id = ${telegramId})`;
	const scheduleFilter = telegramId === undefined
		? sql`HAVING r.is_available OR r.is_unavailable OR COUNT(m.id) > 0`
		: sql`HAVING COUNT(m.id) > 0`;
	const dateFilter = week
		? sql`r.date BETWEEN ${week.weekStart}::date AND ${week.weekEnd}::date`
		: sql`r.date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::date`;
	const limit = latest ? sql`LIMIT 1` : sql``;
	return await sql`
		SELECT r.date::text AS date, r.is_available AS "isAvailable", r.is_unavailable AS "isUnavailable",
			COALESCE(jsonb_agg(jsonb_build_object(
				'author', COALESCE(a.nickname, NULLIF(m.author, ''), ${everyoneAuthor}::text), 'body', m.body
			) ORDER BY m.entry_order) FILTER (WHERE m.id IS NOT NULL), '[]'::jsonb) AS memos
		FROM fitness_records r
		LEFT JOIN fitness_memos m ON m.date = r.date ${authorFilter}
		LEFT JOIN fitness_authors a ON a.id = m.author_id
		WHERE ${dateFilter}
		GROUP BY r.date
		${scheduleFilter}
		ORDER BY r.date
		${limit}
	` as FitnessSchedule[];
}

export function listUpcomingFitnessSchedules(latest: boolean, telegramId?: string) {
	return queryFitnessSchedules(latest, telegramId);
}

export async function listWeeklyFitnessSchedules(now = new Date()): Promise<FitnessWeeklySchedule> {
	const { year, month, day } = Object.fromEntries(seoulDateFormatter.formatToParts(now).map(({ type, value }) => [type, value]));
	const monday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
	monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
	const sunday = new Date(monday);
	sunday.setUTCDate(sunday.getUTCDate() + 6);
	const week = { weekStart: monday.toISOString().slice(0, 10), weekEnd: sunday.toISOString().slice(0, 10) };
	const schedules = await queryFitnessSchedules(false, undefined, week);
	return {
		...week,
		schedules: schedules.map((schedule) => ({
			...schedule,
			dayOfWeek: weekdayFormatter.format(new Date(schedule.date))
		}))
	};
}

export async function saveFitnessChange(change: FitnessRecordSaveRequest) {
	await ensureFitnessTable();
	const sql = getNeonSql();
	if (change.action === "availability") {
		await sql`
			INSERT INTO fitness_records (date, is_available, is_unavailable)
			VALUES (${change.date}, ${change.isAvailable}, ${change.isUnavailable})
			ON CONFLICT (date) DO UPDATE SET is_available = EXCLUDED.is_available,
				is_unavailable = EXCLUDED.is_unavailable, updated_at = NOW()
		`;
	} else if (change.action === "deleteMemo") {
		const { id, revision } = change.memo;
		// Clear the legacy source atomically so a later cold start cannot restore this memo.
		const deleted = await sql`
			WITH deleted AS (
				DELETE FROM fitness_memos
				WHERE date = ${change.date} AND id = ${id} AND revision = ${revision}
				RETURNING date, id
			), cleared_legacy AS (
				UPDATE fitness_records r SET memo = '', updated_at = NOW()
				FROM deleted d
				WHERE r.date = d.date AND d.id = ${legacyMemoId}::uuid
				RETURNING r.date
			)
			SELECT d.id FROM deleted d LEFT JOIN cleared_legacy c ON c.date = d.date
		`;
		if (!deleted.length) {
			const existing = await sql`
				SELECT id FROM fitness_memos WHERE date = ${change.date} AND id = ${id}
			`;
			if (existing.length) error(409, "메모가 변경되었습니다. 목록에서 다시 열어 주세요.");
		}
	} else {
		const { id, authorId, body, revision } = change.memo;
		let author = authorId === undefined ? change.memo.author.trim() : "";
		if (authorId) {
			const [profile] = await sql`SELECT nickname FROM fitness_authors WHERE id = ${authorId}`;
			if (!profile) error(400, "작성자 목록을 새로고침한 뒤 다시 선택해 주세요.");
			author = profile.nickname;
		}
		if (change.action === "addMemo") {
			const [, inserted] = await sql.transaction([
				sql`INSERT INTO fitness_records (date) VALUES (${change.date}) ON CONFLICT (date) DO NOTHING`,
				sql`
					INSERT INTO fitness_memos (date, id, author, author_id, body)
					VALUES (${change.date}, ${id}, ${author}, ${authorId ?? null}, ${body})
					ON CONFLICT (date, id) DO UPDATE SET id = EXCLUDED.id
					WHERE fitness_memos.body = EXCLUDED.body
						AND fitness_memos.author_id IS NOT DISTINCT FROM EXCLUDED.author_id
						AND (EXCLUDED.author_id IS NOT NULL OR fitness_memos.author = EXCLUDED.author)
					RETURNING id
				`
			]);
			if (!inserted.length) error(409, "이미 저장된 메모입니다. 목록에서 다시 열어 주세요.");
		} else {
			// An older client can send either the stored author text or the profile's current nickname.
			const matchesLegacyAuthor = sql`(m.author = ${author} OR EXISTS (
				SELECT 1 FROM fitness_authors WHERE id = m.author_id AND nickname = ${author}
			))`;
			const matchesAuthor = authorId === undefined ? matchesLegacyAuthor : sql`
				(m.author_id IS NOT DISTINCT FROM ${authorId}::uuid AND (m.author_id IS NOT NULL OR m.author = ${author}))
			`;
			const updated = await sql`
				UPDATE fitness_memos m SET author = ${author}, body = ${body},
					author_id = CASE WHEN ${authorId === undefined}::boolean AND ${matchesLegacyAuthor}
						THEN m.author_id ELSE ${authorId ?? null}::uuid END,
					revision = CASE WHEN revision = ${revision} THEN revision + 1 ELSE revision END
				WHERE date = ${change.date} AND id = ${id}
					AND (revision = ${revision} OR (body = ${body} AND ${matchesAuthor}))
				RETURNING id
			`;
			if (!updated.length) error(409, "메모가 변경되었습니다. 목록에서 다시 열어 주세요.");
		}
	}
	return listFitnessRecords();
}
