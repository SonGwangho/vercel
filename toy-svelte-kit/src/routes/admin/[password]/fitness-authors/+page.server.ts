import { error, fail, isHttpError } from "@sveltejs/kit";
import { isValidAdminPassword } from "$lib/server/adminAccess";
import { addFitnessAuthor, listFitnessAuthors } from "$lib/server/fitness";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ parent, setHeaders }) => {
	setHeaders({ "cache-control": "private, no-store" });
	await parent();

	try {
		return { authors: await listFitnessAuthors(), loadError: "" };
	} catch (cause) {
		console.error("Failed to load fitness authors", cause);
		return { authors: [], loadError: "작성자 명단을 불러오지 못했습니다." };
	}
};

export const actions = {
	add: async ({ request, params }) => {
		// A form action runs independently of the parent layout's load.
		if (!isValidAdminPassword(params.password)) error(404, "Not found");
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
