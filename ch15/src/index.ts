import { dispatch } from "./dispatch.ts";
import { cleanup } from "./jobs.ts";

export default {
	async scheduled(controller): Promise<void> {
		// Date.now() ではなく、予定の時刻で振り分ける。起きるのが遅れても取りこぼさない。
		const done = await dispatch(controller.scheduledTime, {
			// この小さな道具では、突き合わせと集計は中身を持たない。本体のアプリの関数を差し込む。
			reconcile: async () => {},
			summary: async () => {},
			cleanup: async () => console.log({ event: "cleanup", ...(await cleanup()) }),
		});
		if (done.length > 0) console.log({ event: "scheduled", done });
		// 全部を動かし終えてから、定期実行の記録にも失敗を残す。
		if (done.some(({ ok }) => !ok)) throw new Error("scheduled_job_failed");
	},
} satisfies ExportedHandler;
