import { requestDeletion, resumeDeletions } from "./account.ts";
import { ask, forgetUsage } from "./ask.ts";
import { callback, login, logout } from "./auth/routes.ts";
import { KEEP_EVENTS, reconcile } from "./billing/reconcile.ts";
import { checkout, portal, refresh } from "./billing/routes.ts";
import { webhook } from "./billing/webhook.ts";
import { answerQuestions, me, openQuestions } from "./drill.ts";
import { archiveEvents } from "./files/archive.ts";
import { fileUsage, workerFiles, workerSql } from "./files/worker.ts";
import { health } from "./health.ts";
import { isSameOrigin, json } from "./http.ts";
import { failed } from "./limits.ts";
import { listNotes, readFigure, readNote } from "./notes/routes.ts";
import { progress, updateEveryone } from "./progress.ts";

async function route(request: Request, ctx: ExecutionContext): Promise<Response> {
	const { pathname } = new URL(request.url);
	// Stripe からの通知はブラウザの操作ではないので、Origin ではなく署名で確かめる。
	if (pathname === "/api/stripe/webhook" && request.method === "POST") return webhook(request);
	if (request.method === "POST" && !isSameOrigin(request)) {
		return json({ error: "bad_origin" }, 403);
	}
	switch (`${request.method} ${pathname}`) {
		case "GET /api/health":
			return health();
		case "GET /auth/login":
			return login(request);
		case "GET /auth/callback":
			return callback(request);
		case "POST /auth/logout":
			return logout(request);
		case "GET /api/me":
			return me(request);
		case "GET /api/progress":
			return progress(request);
		case "GET /api/notes":
			return listNotes(request);
		case "POST /api/questions/open":
			return openQuestions(request);
		case "POST /api/questions/answer":
			return answerQuestions(request);
		case "POST /api/ask":
			return ask(request);
		case "POST /api/billing/checkout":
			return checkout(request);
		case "POST /api/billing/refresh":
			return refresh(request);
		case "POST /api/billing/portal":
			return portal(request);
		case "POST /api/account/delete":
			return requestDeletion(request, ctx);
	}
	if (request.method === "GET") {
		const [, slug] = pathname.match(/^\/api\/notes\/([a-z0-9-]{1,40})$/) ?? [];
		if (slug) return readNote(request, slug);
		// 名前の形が違うものは、R2 に聞く前に断る。
		const [, figure] =
			pathname.match(/^\/api\/figures\/([0-9a-f]{32}\.(?:png|webp|jpg|mp4))$/) ?? [];
		if (figure) return readFigure(request, figure);
	}
	return json({ error: "not_found" }, 404);
}

export default {
	async fetch(request, _env, ctx): Promise<Response> {
		try {
			return await route(request, ctx);
		} catch (error) {
			return failed(error);
		}
	},

	/** 1日1回。退会の続きを進め、Stripe と D1 を突き合わせる。 */
	async scheduled(): Promise<void> {
		console.log({ event: "deletions", ...(await resumeDeletions()) });
		console.log({ event: "reconcile", ...(await reconcile()) });
		console.log({ event: "ai_usage", deleted: await forgetUsage() });
		console.log({ event: "everyone", changed: await updateEveryone() });
		const before = Math.floor(Date.now() / 1000) - KEEP_EVENTS;
		const archived = await archiveEvents(workerFiles(), workerSql, before);
		console.log({ event: "archive", ...archived });
		console.log({ event: "file_usage", ...(await fileUsage()) });
	},
} satisfies ExportedHandler;
