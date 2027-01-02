import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	const production = mode === "production";
	const fake = mode === "fake";
	const local = fake || mode === "development";
	// 下の4つの値は、API の側の cloudflare.config.ts と同じものを書く。
	const name = fake ? "drill-fake" : production ? "drill" : "drill-dev";
	const clientId = fake
		? "client_fake_drill"
		: production
			? "client_REPLACE_LIVE"
			: "client_REPLACE_TEST";
	const workosApi = fake ? "http://localhost:8799" : "https://api.workos.com";

	return {
		worker: {
			name: local ? `${name}-front` : name,
			compatibilityDate: "2026-12-17",
			entrypoint,
			// 外から開けるのは、このフロントだけ。
			workersDev: true,
			previewUrls: false,
			assets: {
				runWorkerFirst: ["/api/*", "/auth/*"],
				notFoundHandling: "404-page",
			},
			observability: {
				// 記録の残し方は、API の側と同じ（第4章）。IP アドレスが残りうる自動の記録は止める。
				enabled: true,
				redactQueryString: true,
				logs: { enabled: true, invocationLogs: false },
				traces: { enabled: true, headSamplingRate: 0.05 },
			},
			env: {
				// 中からだけ呼べる、API の Worker。
				API: bindings.worker({ worker: local ? name : `${name}-api` }),
				// 1人あたり、60秒に60回まで。
				PER_USER: bindings.rateLimit({
					namespace: "6001",
					simple: { limit: 60, period: 60 },
				}),
				// 図は別に数える。1人あたり、60秒に300回まで。
				PER_USER_FIGURES: bindings.rateLimit({
					namespace: "6002",
					simple: { limit: 300, period: 60 },
				}),
				WORKOS_API: bindings.text(workosApi),
				WORKOS_CLIENT_ID: bindings.text(clientId),
				WORKOS_ISSUER: bindings.text(`${workosApi}/user_management/${clientId}`),
			},
		},
	};
});
