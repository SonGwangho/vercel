import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { listWeeklyFitnessSchedules } from "$lib/server/fitness";
import { withApiHook } from "$lib/server/hooks/api";

const getWeekly: RequestHandler = async () => json(await listWeeklyFitnessSchedules());

export const GET = withApiHook(getWeekly);
