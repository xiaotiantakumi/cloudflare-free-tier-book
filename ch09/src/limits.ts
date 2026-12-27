import { json } from "./http.ts";

const HOUR = 60 * 60 * 1000;

/** D1 の無料の枠が尽きたときのエラー文（公式）。読む行と書く行の2種類がある。 */
const DAILY_LIMIT = /free tier daily row (read|write) limit/;

/** 枠が戻る時刻。UTC の0時、日本時間の朝9時。 */
export function nextReset(now = Date.now()): Date {
	return new Date((Math.floor(now / (24 * HOUR)) + 1) * 24 * HOUR);
}

/** 途中で起きた失敗を、画面が読める答えに直す。中身の文は外に出さない。 */
export function failed(error: unknown): Response {
	const kind = String(error).match(DAILY_LIMIT)?.[1];
	if (kind) {
		console.error({ event: "d1_daily_limit", kind });
		return json({ error: "closed_until", until: nextReset().toISOString() }, 503);
	}
	console.error({ event: "failed", message: String(error) });
	return json({ error: "try_again" }, 503);
}
