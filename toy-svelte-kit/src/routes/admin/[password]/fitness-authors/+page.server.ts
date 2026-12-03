import { error, fail, isHttpError } from "@sveltejs/kit";
import { isValidAdminPassword } from "$lib/server/adminAccess";
import { addFitnessAuthor, listFitnessAuthors, updateFitnessAuthor } from "$lib/server/fitness";
import type { Actions, PageServerLoad, RequestEvent } from "./$types";

export const load: PageServerLoad = async ({ parent, setHeaders, url }) => {
	setHeaders({ "cache-control": "private, no-store" });
	await parent();

	try {
		const editId = url.searchParams.get("edit");
		const authors = await listFitnessAuthors();
		return { authors, editingAuthor: authors.find((author) => author.id === editId) ?? null, loadError: "" };
	} catch (cause) {
		console.error("Failed to load fitness authors", cause);
		return { authors: [], editingAuthor: null, loadError: "작성자 명단을 불러오지 못했습니다." };
	}
};

async function saveAuthor({ request, params }: RequestEvent, editing: boolean) {
	// A form action runs independently of the parent layout's load.
	if (!isValidAdminPassword(params.password)) error(404, "Not found");
	const data = await request.formData();
	const values = {
		name: String(data.get("name") ?? ""),
		nickname: String(data.get("nickname") ?? ""),
		telegramId: String(data.get("telegramId") ?? "")
	};
	try {
		if (editing) {
			await updateFitnessAuthor(String(data.get("id") ?? ""), values);
		} else {
			await addFitnessAuthor(values);
		}
		return { message: editing ? "작성자 정보를 수정했습니다." : "작성자를 추가했습니다." };
	} catch (cause) {
		if (isHttpError(cause)) return fail(cause.status, { error: cause.body.message, values });
		console.error("Failed to save a fitness author", cause);
		return fail(503, { error: "작성자 정보를 저장하지 못했습니다. 다시 시도해 주세요.", values });
	}
}

export const actions = {
	add: (event) => saveAuthor(event, false),
	update: (event) => saveAuthor(event, true)
} satisfies Actions;
