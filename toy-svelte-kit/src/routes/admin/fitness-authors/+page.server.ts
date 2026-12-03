import { fail, isHttpError } from "@sveltejs/kit";
import type { FitnessAuthor } from "$lib";
import { addFitnessAuthor, listFitnessAuthors } from "$lib/server/fitness";
import { hasFitnessAdminAccess, hasFitnessAdminSecret, unlockFitnessAdmin } from "$lib/server/fitnessAccess";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ cookies, setHeaders }) => {
	setHeaders({ "cache-control": "private, no-store" });
	const configured = hasFitnessAdminSecret();
	const unlocked = hasFitnessAdminAccess(cookies);
	if (!unlocked) return { configured, unlocked, authors: [], loadError: "" };

	try {
		return { configured, unlocked, authors: await listFitnessAuthors(), loadError: "" };
	} catch (cause) {
		console.error("Failed to load fitness authors", cause);
		return { configured, unlocked, authors: [], loadError: "작성자 명단을 불러오지 못했습니다." };
	}
};

export const actions = {
	unlock: async ({ request, cookies }) => {
		if (!hasFitnessAdminSecret()) return fail(503, { error: "작성자 관리 비밀번호가 설정되지 않았습니다." });
		const data = await request.formData();
		if (!unlockFitnessAdmin(cookies, String(data.get("password") ?? ""))) {
			return fail(401, { error: "관리 비밀번호를 확인해 주세요." });
		}
		return { message: "" };
	},
	add: async ({ request, cookies }) => {
		if (!hasFitnessAdminAccess(cookies)) {
			return fail<{ error: string; values?: Omit<FitnessAuthor, "id"> }>(401, { error: "관리 화면에 다시 로그인해 주세요." });
		}
		const data = await request.formData();
		const values = {
			name: String(data.get("name") ?? ""),
			nickname: String(data.get("nickname") ?? ""),
			telegramId: String(data.get("telegramId") ?? "")
		};
		try {
			await addFitnessAuthor(values);
			return { message: "작성자를 추가했습니다." };
		} catch (cause) {
			if (isHttpError(cause)) return fail(cause.status, { error: cause.body.message, values });
			console.error("Failed to add a fitness author", cause);
			return fail(503, { error: "작성자를 추가하지 못했습니다. 다시 시도해 주세요.", values });
		}
	}
} satisfies Actions;
