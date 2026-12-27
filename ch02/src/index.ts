import { env } from "cloudflare:workers";

/** Worker と D1 がつながっているかを見るための入口。表はまだ1つも無い。 */
async function health(): Promise<Response> {
	const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
	return Response.json(
		{ ok: row?.ok === 1, stage: env.STAGE },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export default {
	async fetch(request): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (request.method === "GET" && pathname === "/api/health") {
			return health();
		}
		return Response.json({ error: "not_found" }, { status: 404 });
	},
} satisfies ExportedHandler;
