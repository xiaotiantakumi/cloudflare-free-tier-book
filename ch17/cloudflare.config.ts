import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "drill-nightly-check",
		compatibilityDate: "2026-12-17",
		entrypoint,
		workersDev: false,
		previewUrls: false,
		// 日本時間の午前9時10分。前の日（UTC）の数が出そろったあと。
		triggers: [triggers.scheduled({ schedule: "10 0 * * *" })],
		env: {
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000017" }),
			// AI には手元の代わりがない。試験では偽物を渡し、この部品は呼ばない。
			AI: bindings.ai({ dev: { remote: true } }),
			// 通知の送り先（チャットの受け口の URL など）。URL そのものが秘密。
			NOTIFY_URL: bindings.secret(),
		},
	},
});
