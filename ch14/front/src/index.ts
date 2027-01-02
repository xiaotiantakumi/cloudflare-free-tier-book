import { env } from "cloudflare:workers";
import { ACCESS_COOKIE, readCookie } from "../../src/auth/cookies.ts";
import { VerifyError, verifyAccessToken } from "../../src/auth/verify.ts";

/** ログインしていなくても通す住所。 */
const OPEN = new Set([
	"GET /api/health",
	"GET /auth/login",
	"GET /auth/callback",
	"POST /auth/logout",
	// Stripe からの通知。署名は API の Worker が確かめる。
	"POST /api/stripe/webhook",
]);

/** ログインした人だけに通す住所。入口を足したら、ここにも足す。 */
const MEMBER =
	/^(GET \/api\/(me|progress|notes(\/[a-z0-9-]+)?|figures\/[\w.]+)|POST \/api\/(questions\/(open|answer)|ask|billing\/(checkout|refresh|portal)|account\/delete))$/;

const refuse = (error: string, status: number) =>
	Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export default {
	async fetch(request): Promise<Response> {
		const call = `${request.method} ${new URL(request.url).pathname}`;
		if (OPEN.has(call)) return env.API.fetch(request);
		// 一覧にない住所は、API の Worker まで届かない。
		if (!MEMBER.test(call)) return refuse("not_found", 404);

		const token = readCookie(request, ACCESS_COOKIE);
		if (!token) return refuse("signed_out", 401);
		let userId: string;
		try {
			// 期限が切れていても、署名が正しければ、だれの要求かは分かる。更新は API の側に任せる。
			({ userId } = await verifyAccessToken(token, { allowExpired: true }));
		} catch (error) {
			const reason = error instanceof VerifyError ? error.reason : "malformed";
			// 公開鍵が手元にないだけなら、判断を API の側に任せる。ほかは、ここで断る。
			if (reason === "unknown_key" || reason === "keys_unavailable") return env.API.fetch(request);
			console.log({ event: "auth_failed", reason });
			return refuse("signed_out", 401);
		}
		// 図は1ページで何枚も呼ぶので、別に数える。
		const counter = call.startsWith("GET /api/figures/") ? env.PER_USER_FIGURES : env.PER_USER;
		const { success } = await counter.limit({ key: userId });
		// 429 は Cloudflare の枠が尽きた印に取っておき、自分で断るときは 503 にする。
		return success ? env.API.fetch(request) : refuse("try_again", 503);
	},
} satisfies ExportedHandler;
