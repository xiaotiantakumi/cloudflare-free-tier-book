import { env } from "cloudflare:workers";
import { type Count, judge } from "./judge.ts";
import { type Model, report } from "./report.ts";
import { dayOf } from "./tally.ts";

const DAY = 24 * 60 * 60 * 1000;

/** 前の日（UTC）を、その前の7日と比べて知らせる。古い行はここで消す。 */
export async function nightly(time: number, ai: Model, send: (text: string) => Promise<void>) {
	const day = dayOf(time - DAY);
	const { results } = await env.DB.prepare(
		"SELECT day, kind, n FROM failures WHERE day >= ? AND day <= ?",
	)
		.bind(dayOf(time - 8 * DAY), day)
		.all<Count>();
	await send(await report(day, judge(results, day), ai));
	await env.DB.prepare("DELETE FROM failures WHERE day < ?")
		.bind(dayOf(time - 35 * DAY))
		.run();
}

async function notify(text: string): Promise<void> {
	const response = await fetch(env.NOTIFY_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text }),
	});
	if (!response.ok) throw new Error(`notify_${response.status}`);
}

export default {
	async scheduled(controller): Promise<void> {
		await nightly(controller.scheduledTime, env.AI, notify);
	},
} satisfies ExportedHandler;
