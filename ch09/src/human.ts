import { env } from "cloudflare:workers";
import { json } from "./http.ts";

/** Turnstile の印は、最大で2,048文字（公式）。 */
const MAX_TOKEN = 2048;

type Outcome = {
	success?: boolean;
	action?: string;
	hostname?: string;
	"error-codes"?: string[];
};

/**
 * 画面の Turnstile が出した印を、Cloudflare に確かめる。通れば undefined、だめなら返すべき応答。
 * D1 や Stripe に触る前に呼ぶ。
 */
export async function requireHuman(token: unknown, action: string): Promise<Response | undefined> {
	// 印がないものは、外に聞くまでもなく断る。
	if (typeof token !== "string" || !token || token.length > MAX_TOKEN) return rejected("no_token");

	let outcome: Outcome;
	try {
		const response = await fetch(`${env.TURNSTILE_API}/turnstile/v0/siteverify`, {
			method: "POST",
			// remoteip は任意の項目なので、利用者の IP アドレスは渡さない。
			body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
			signal: AbortSignal.timeout(5000),
		});
		outcome = await response.json<Outcome>();
	} catch (error) {
		// 確かめられないときは通さない。通すと、相手を落とすだけで守りが外れる。
		console.warn({ event: "human_check_unavailable", message: String(error) });
		return json({ error: "try_again" }, 503);
	}
	if (!outcome.success) return rejected(outcome["error-codes"]?.join(",") ?? "unknown");
	// 別の画面や、別のサイトで取った印を持ち込ませない。
	if (outcome.action !== action) return rejected("wrong_action");
	if (outcome.hostname !== new URL(env.APP_ORIGIN).hostname) return rejected("wrong_hostname");
	return undefined;
}

function rejected(reason: string): Response {
	console.log({ event: "human_check_failed", reason });
	return json({ error: "human_check_failed" }, 403);
}
