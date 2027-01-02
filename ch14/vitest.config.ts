import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { createFakeAi } from "./fake/ai.ts";
import { createFakeStripe } from "./fake/stripe.ts";
import { createFakeTurnstile } from "./fake/turnstile.ts";
import { createFakeWorkos } from "./fake/workos.ts";

const vars = {
	APP_ORIGIN: "https://drill.test",
	WORKOS_API: "https://api.workos.com",
	WORKOS_CLIENT_ID: "client_test",
	WORKOS_ISSUER: "https://api.workos.com/user_management/client_test",
	WORKOS_API_KEY: "test_api_key",
	COOKIE_KEY: btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i))).replace(
		"=",
		"",
	), // 試験だけの鍵
	STRIPE_API: "https://api.stripe.com",
	STRIPE_PRICE: "price_test",
	STRIPE_KEY: "sk_test_local",
	STRIPE_WEBHOOK_SECRET: "whsec_local",
	TURNSTILE_API: "https://challenges.cloudflare.com",
	TURNSTILE_SECRET: "turnstile_local",
	AI_FAKE: "https://ai.test",
	AI_DAILY: "300",
};

export default defineConfig({
	plugins: [
		cloudflareTest(async () => {
			const fakeWorkos = await createFakeWorkos({
				origin: vars.WORKOS_API,
				clientId: vars.WORKOS_CLIENT_ID,
				apiKey: vars.WORKOS_API_KEY,
				redirectUri: `${vars.APP_ORIGIN}/auth/callback`,
			});
			const fakeStripe = createFakeStripe({
				origin: vars.STRIPE_API,
				key: vars.STRIPE_KEY,
				price: vars.STRIPE_PRICE,
			});
			const fakeTurnstile = createFakeTurnstile({
				origin: vars.TURNSTILE_API,
				secret: vars.TURNSTILE_SECRET,
				hostname: new URL(vars.APP_ORIGIN).hostname,
			});
			const fakeAi = createFakeAi();
			return {
				config: true,
				// 試験は Cloudflare につながない。書かないと、AI の部品のためにログインを求める。
				remoteBindings: false,
				miniflare: {
					bindings: { ...vars, TEST_MIGRATIONS: await readD1Migrations("./migrations") },
					// Worker から外への通信は全部ここに来る。本物には届かない。
					outboundService(request: Request) {
						const { origin } = new URL(request.url);
						if (origin === vars.WORKOS_API) return fakeWorkos(request);
						if (origin === vars.STRIPE_API) return fakeStripe(request);
						if (origin === vars.TURNSTILE_API) return fakeTurnstile(request);
						if (origin === vars.AI_FAKE) return fakeAi(request);
						return new Response("blocked by test", { status: 599 });
					},
				},
			};
		}),
	],
	// 遅い PC でも途中で打ち切られないように、1件の上限を既定の5秒から延ばす。
	// front/ の試験は、front/ の中で動かす。
	test: { include: ["test/*.test.ts"], setupFiles: ["./test/setup.ts"], testTimeout: 30_000 },
});
