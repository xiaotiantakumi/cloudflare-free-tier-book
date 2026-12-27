/** 定期処理の振り分け。時刻は Cron と同じ UTC で書き、日本時間は注釈に残す。 */
export type Slot = { name: string; hour: number | "every"; minute: number };

export const SLOTS: Slot[] = [
	// 日本時間の午前3時半。Stripe との突き合わせ（第5章）。
	{ name: "reconcile", hour: 18, minute: 30 },
	// 日本時間の午前8時。枠が戻る1時間前に、重めの集計を置く（A3）。
	{ name: "summary", hour: 23, minute: 0 },
	// 毎時15分。期限切れの片づけ。
	{ name: "cleanup", hour: "every", minute: 15 },
];

export function due(time: number): string[] {
	const at = new Date(time);
	return SLOTS.flatMap((slot) => {
		const hourMatches = slot.hour === "every" || slot.hour === at.getUTCHours();
		return hourMatches && slot.minute === at.getUTCMinutes() ? [slot.name] : [];
	});
}

export type Outcome = { name: string; ok: boolean };

/** 当てはまる仕事を順に動かす。1つが失敗しても、次は動かす。 */
export async function dispatch(
	time: number,
	jobs: Record<string, () => Promise<void>>,
): Promise<Outcome[]> {
	const done: Outcome[] = [];
	for (const name of due(time)) {
		try {
			const job = jobs[name];
			// 名前の打ち間違い。黙って飛ばすと、動いていないのに成功と残る。
			if (!job) throw new Error("unknown_job");
			await job();
			done.push({ name, ok: true });
		} catch (error) {
			console.error({ event: "job_failed", name, message: String(error) });
			done.push({ name, ok: false });
		}
	}
	return done;
}

/**
 * 1つの枠に、いくつかの処理を入れる。順に動かし、1つが失敗しても次へ進む。
 * 失敗があれば最後に例外を投げ、枠の結果も失敗にする。
 */
export function inOrder(steps: Record<string, () => Promise<void>>): () => Promise<void> {
	return async () => {
		const failed: string[] = [];
		for (const [name, step] of Object.entries(steps)) {
			try {
				await step();
			} catch (error) {
				console.error({ event: "step_failed", name, message: String(error) });
				failed.push(name);
			}
		}
		if (failed.length > 0) throw new Error(`steps_failed: ${failed.join(", ")}`);
	};
}
