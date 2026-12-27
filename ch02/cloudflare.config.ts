import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	// 本番は mode が "production" のときだけ。それ以外は全部、検証用になる。
	const production = mode === "production";
	const name = production ? "drill" : "drill-dev";

	return {
		worker: {
			name,
			compatibilityDate: "2026-12-17",
			entrypoint,
			assets: {
				// /api/ の下だけ、静的ファイルより先に Worker を起こす。
				runWorkerFirst: ["/api/*"],
				// 無いファイルには public/404.html を返す。上の runWorkerFirst と2つそろうと、Worker は起きない。
				notFoundHandling: "404-page",
			},
			observability: {
				enabled: true,
				logs: { enabled: true },
				traces: { enabled: true, headSamplingRate: 0.05 },
				issues: { enabled: true },
			},
			env: {
				STAGE: bindings.text(production ? "production" : "development"),
				// Worker と同じ名前の D1。検証用と本番用は別のデータベースになる。
				DB: bindings.d1({ name }),
			},
		},
	};
});
