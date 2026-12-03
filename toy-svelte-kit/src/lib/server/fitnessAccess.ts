import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { dev } from "$app/environment";
import { env } from "$env/dynamic/private";
import { error, type Cookies } from "@sveltejs/kit";

const adminCookie = "fitness_admin";
const adminPath = "/admin/fitness-authors";
const adminSessionSeconds = 60 * 60;

function secretsMatch(actual: string, expected: string): boolean {
	const hash = (value: string) => createHash("sha256").update(value).digest();
	return timingSafeEqual(hash(actual), hash(expected));
}

export function requireFitnessApiToken(request: Request): void {
	const token = env.FITNESS_API_TOKEN;
	if (!token) error(503, "일정 조회 API 인증이 설정되지 않았습니다.");
	const authorization = request.headers.get("authorization") ?? "";
	if (!secretsMatch(authorization, `Bearer ${token}`)) {
		error(401, "일정 조회 API 토큰을 확인해 주세요.");
	}
}

function signExpiry(expiry: string, secret: string): string {
	return createHmac("sha256", secret).update(`fitness_admin:${expiry}`).digest("hex");
}

export function hasFitnessAdminSecret(): boolean {
	return Boolean(env.FITNESS_ADMIN_SECRET);
}

export function hasFitnessAdminAccess(cookies: Cookies): boolean {
	const secret = env.FITNESS_ADMIN_SECRET;
	const session = cookies.get(adminCookie);
	if (!secret || !session) return false;
	const [expiry, signature] = session.split(".");
	return Boolean(signature && Number(expiry) > Date.now() && secretsMatch(signature, signExpiry(expiry, secret)));
}

export function unlockFitnessAdmin(cookies: Cookies, password: string): boolean {
	const secret = env.FITNESS_ADMIN_SECRET;
	if (!secret || !secretsMatch(password, secret)) return false;
	const expiry = String(Date.now() + adminSessionSeconds * 1000);
	cookies.set(adminCookie, `${expiry}.${signExpiry(expiry, secret)}`, {
		path: adminPath,
		httpOnly: true,
		sameSite: "strict",
		secure: !dev,
		maxAge: adminSessionSeconds
	});
	return true;
}
