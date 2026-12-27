import { requestDeletion, resumeDeletions } from "./account.ts";
import { callback, login, logout } from "./auth/routes.ts";
import { reconcile } from "./billing/reconcile.ts";
import { checkout, portal } from "./billing/routes.ts";
import { webhook } from "./billing/webhook.ts";
import { answerQuestion, listQuestions, openQuestion, progress } from "./drill.ts";
import { health } from "./health.ts";
import { isSameOrigin, json } from "./http.ts";
import { requireMember } from "./users.ts";

async function me(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	return json({ userId: member.userId, paid: member.paid }, 200, member.cookies);
}

export default {
	async fetch(request, _env, ctx): Promise<Response> {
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
			case "GET /api/questions":
				return listQuestions(request);
			case "GET /api/progress":
				return progress(request);
			case "POST /api/billing/checkout":
				return checkout(request);
			case "POST /api/billing/portal":
				return portal(request);
			case "POST /api/account/delete":
				return requestDeletion(request, ctx);
		}
		const [, id, action] = pathname.match(/^\/api\/questions\/(\w+)\/(open|answer)$/) ?? [];
		if (id && request.method === "POST") {
			return action === "open" ? openQuestion(request, id) : answerQuestion(request, id);
		}
		return json({ error: "not_found" }, 404);
	},

	/** 1日1回。退会の続きを進め、Stripe と D1 を突き合わせる。 */
	async scheduled(): Promise<void> {
		console.log({ event: "deletions", ...(await resumeDeletions()) });
		console.log({ event: "reconcile", ...(await reconcile()) });
	},
} satisfies ExportedHandler;
