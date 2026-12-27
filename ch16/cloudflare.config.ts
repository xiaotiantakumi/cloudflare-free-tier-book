import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "drill-closed-day",
		compatibilityDate: "2026-12-17",
		entrypoint,
		workersDev: false,
		previewUrls: false,
		// /api/ だけ Worker を起こす。本文のページは、枠が尽きても出る。
		assets: { runWorkerFirst: ["/api/*"] },
		triggers: [triggers.scheduled({ schedule: "30 18 * * *" })],
		env: {
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000016" }),
			MAX_USERS: bindings.text("2270"),
			// 支払いの会社の代わり。試験では偽物が答える。
			BILLING_URL: bindings.text("https://billing.test"),
			NOTIFY_KEY: bindings.secret(),
		},
	},
});
