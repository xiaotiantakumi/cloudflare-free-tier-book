import { env } from "cloudflare:workers";
import { authenticate } from "./auth/session.ts";
import { json } from "./http.ts";

export type Member = { userId: string; cookies: string[] };

/** ログイン済みで、利用を止められていない会員だけを通す。それ以外は返すべき応答を返す。 */
export async function requireMember(request: Request): Promise<Member | Response> {
	const result = await authenticate(request);
	if (result.kind === "unavailable") return json({ error: "try_again" }, 503, result.cookies);
	if (result.kind === "signed_out") return json({ error: "login_required" }, 401, result.cookies);

	const { userId } = result.token;
	const user = await env.DB.prepare("SELECT status FROM users WHERE id = ?")
		.bind(userId)
		.first<{ status: string }>();
	if (user?.status !== "active") return json({ error: "account_unavailable" }, 403);
	return { userId, cookies: result.cookies };
}
