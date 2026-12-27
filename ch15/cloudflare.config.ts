import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "drill-backstage",
		compatibilityDate: "2026-12-17",
		entrypoint,
		workersDev: false,
		previewUrls: false,
		// 定期処理は1本だけ。15分ごとに起きて、時刻を見て中身を選ぶ。
		triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
		env: {
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000015" }),
		},
	},
});
