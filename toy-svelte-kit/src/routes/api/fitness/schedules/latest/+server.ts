import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { listUpcomingFitnessSchedules, normalizeFitnessTelegramId } from "$lib/server/fitness";
import { requireFitnessApiToken } from "$lib/server/fitnessAccess";
import { withApiHook } from "$lib/server/hooks/api";

const getLatest: RequestHandler = async ({ request, url }) => {
	requireFitnessApiToken(request);
	const input = url.searchParams.get("telegramId");
	const telegramId = input === null ? undefined : normalizeFitnessTelegramId(input);
	if (telegramId === null) error(400, "telegramId에 숫자 사용자 ID를 입력해 주세요.");
	const [schedule] = await listUpcomingFitnessSchedules(true, telegramId);
	return json({ schedule: schedule ?? null });
};

export const GET = withApiHook(getLatest);
