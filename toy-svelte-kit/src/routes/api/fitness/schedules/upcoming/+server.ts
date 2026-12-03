import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { listUpcomingFitnessSchedules } from "$lib/server/fitness";
import { requireFitnessApiToken } from "$lib/server/fitnessAccess";
import { withApiHook } from "$lib/server/hooks/api";

const getUpcoming: RequestHandler = async ({ request }) => {
	requireFitnessApiToken(request);
	return json({ schedules: await listUpcomingFitnessSchedules(false) });
};

export const GET = withApiHook(getUpcoming);
