import { env } from "cloudflare:workers";
import { authenticate } from "./auth/session.ts";
import { json } from "./http.ts";

export type Member = { userId: string; paid: boolean; cookies: string[] };

/** 有料の権利があるか。期限を過ぎた行は、通知が届いていなくても無効にする。 */
export async function hasPaidAccess(userId: string): Promise<boolean> {
	const row = await env.DB.prepare(
		"SELECT 1 FROM subscriptions WHERE user_id = ? AND refunded = 0 AND access_until > ? LIMIT 1",
	)
		.bind(userId, Math.floor(Date.now() / 1000))
		.first();
	return row !== null;
}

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
	return { userId, paid: await hasPaidAccess(userId), cookies: result.cookies };
}
