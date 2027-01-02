import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	// 本番は mode が "production" のときだけ。知らない mode は検証用になる（第2章）。
	const production = mode === "production";
	// 手元の偽の発行者につなぐのは --mode fake を付けたときだけ。
	const fake = mode === "fake";
	const local = fake || mode === "development";
	// Worker と D1 の名前。本番、検証用、偽物用を分ける。
	const name = fake ? "drill-fake" : production ? "drill" : "drill-dev";
	// WorkOS のクライアント ID は、本番の環境と検証用の環境で別のもの。
	const clientId = fake
		? "client_fake_drill"
		: production
			? "client_REPLACE_LIVE"
			: "client_REPLACE_TEST";
	const workosApi = fake ? "http://localhost:8799" : "https://api.workos.com";

	// 手元では、これまでどおり1つの Worker で動かす。
	// 公開するときは、名前と外の住所と画面のファイルを、フロント（front/）に譲る。
	const place = local
		? {
				name,
				assets: {
					// この2つの下だけ、静的ファイルより先に Worker を起こす。
					runWorkerFirst: ["/api/*", "/auth/*"],
					// 無いファイルには public/404.html を返す。上の runWorkerFirst と2つそろうと、Worker は起きない。
					notFoundHandling: "404-page" as const,
				},
			}
		: { name: `${name}-api`, workersDev: false };

	return {
		worker: {
			...place,
			compatibilityDate: "2026-12-17",
			entrypoint,
			// 版ごとの URL は、誰でも開けるので作らない。
			previewUrls: false,
			observability: {
				enabled: true,
				// ログとトレースに、URL の ? より後ろを残さない。
				redactQueryString: true,
				// 要求ごとの自動の記録には IP アドレスが残りうるので止め、自分で書くログだけにする。
				logs: { enabled: true, invocationLogs: false },
				traces: { enabled: true, headSamplingRate: 0.05 },
				issues: { enabled: true },
			},
			// 日本時間の午前3時半。Cron は UTC で書く。
			triggers: [triggers.scheduled({ schedule: "30 18 * * *" })],
			env: {
				STAGE: bindings.text(production ? "production" : "development"),
				// 公開する前に、example を自分の workers.dev のサブドメインに直す。
				APP_ORIGIN: bindings.text(
					local ? "http://localhost:5173" : `https://${name}.example.workers.dev`,
				),
				WORKOS_API: bindings.text(workosApi),
				WORKOS_CLIENT_ID: bindings.text(clientId),
				WORKOS_ISSUER: bindings.text(`${workosApi}/user_management/${clientId}`),
				WORKOS_API_KEY: bindings.secret(),
				COOKIE_KEY: bindings.secret(),
				STRIPE_API: bindings.text(fake ? "http://localhost:8798" : "https://api.stripe.com"),
				// 価格の ID は、本番とテスト環境で別のもの。
				STRIPE_PRICE: bindings.text(
					fake ? "price_fake_500" : production ? "price_REPLACE_LIVE" : "price_REPLACE_TEST",
				),
				STRIPE_KEY: bindings.secret(),
				STRIPE_WEBHOOK_SECRET: bindings.secret(),
				TURNSTILE_API: bindings.text(
					fake ? "http://localhost:8797" : "https://challenges.cloudflare.com",
				),
				TURNSTILE_SECRET: bindings.secret(),
				// AI を1日に使う回数の、このサービスの取り分。0 にすれば、聞く機能だけが止まる。
				AI_DAILY: bindings.text("300"),
				// AI には手元の代わりがない。手元で動かしても本物につながり、無料の分が減る。
				AI: bindings.ai({ dev: { remote: true } }),
				AI_FAKE: bindings.text(fake ? "http://localhost:8796" : ""),
				// 手元用の ID は自分で決めた UUID。cf d1 migrations apply --local に渡すために要る。
				DB: bindings.d1(
					fake
						? { id: "00000000-0000-4000-8000-000000000001" }
						: local
							? { id: "00000000-0000-4000-8000-000000000002" }
							: { name },
				),
				// 解説ノートの置き場。KV は名前ではなく ID で指す。公開先の ID は作ったあとに書く。
				NOTES: bindings.kv(fake ? { id: "00000000-0000-4000-8000-000000000010" } : {}),
				// 大きいファイルの置き場。公開の URL は付けず、Worker だけが読み書きする。
				FILES: bindings.r2({ name: `${name}-files` }),
			},
		},
	};
});
