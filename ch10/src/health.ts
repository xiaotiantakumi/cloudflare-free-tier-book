import { env } from "cloudflare:workers";

/** Worker と D1 がつながっているかを見るための入口（第2章）。 */
export async function health(): Promise<Response> {
	const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
	return Response.json(
		{ ok: row?.ok === 1, stage: env.STAGE },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
