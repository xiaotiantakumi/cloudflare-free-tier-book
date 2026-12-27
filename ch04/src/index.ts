import { callback, login, logout } from "./auth/routes.ts";
import { answerQuestion, listQuestions, openQuestion } from "./drill.ts";
import { health } from "./health.ts";
import { isSameOrigin, json } from "./http.ts";
import { requireMember } from "./users.ts";

async function me(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	return json({ userId: member.userId }, 200, member.cookies);
}

export default {
	async fetch(request): Promise<Response> {
		const { pathname } = new URL(request.url);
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
		}
		const [, id, action] = pathname.match(/^\/api\/questions\/(\w+)\/(open|answer)$/) ?? [];
		if (id && request.method === "POST") {
			return action === "open" ? openQuestion(request, id) : answerQuestion(request, id);
		}
		return json({ error: "not_found" }, 404);
	},
} satisfies ExportedHandler;
