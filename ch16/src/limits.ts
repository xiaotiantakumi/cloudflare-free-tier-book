/** 枠の1日は UTC の0時に変わる。日本時間の朝9時。 */
export const quotaDay = (time = Date.now()) => new Date(time).toISOString().slice(0, 10);

export function nextReset(time = Date.now()): string {
	const day = 24 * 60 * 60 * 1000;
	return new Date((Math.floor(time / day) + 1) * day).toISOString();
}

/** D1 の無料の枠が尽きたときのエラー文（公式）。 */
const DAILY_LIMIT = /free tier daily row (read|write) limit/;

export function failed(error: unknown): Response {
	const kind = String(error).match(DAILY_LIMIT)?.[1];
	if (kind) {
		console.error({ event: "d1_daily_limit", kind });
		return Response.json({ error: "closed_until", until: nextReset() }, { status: 503 });
	}
	console.error({ event: "failed", message: String(error) });
	return Response.json({ error: "try_again" }, { status: 503 });
}
