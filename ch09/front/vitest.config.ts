import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { createFakeWorkos } from "../fake/workos.ts";

const WORKOS = "https://api.workos.com";
const CLIENT = "client_test";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => {
			const fakeWorkos = await createFakeWorkos({
				origin: WORKOS,
				clientId: CLIENT,
				apiKey: "test_api_key",
				redirectUri: "https://drill.test/auth/callback",
			});
			return {
				config: true,
				miniflare: {
					bindings: {
						WORKOS_API: WORKOS,
						WORKOS_CLIENT_ID: CLIENT,
						WORKOS_ISSUER: `${WORKOS}/user_management/${CLIENT}`,
					},
					// API の Worker の代わり。届いた住所を、そのまま返す。
					serviceBindings: {
						API: (request: Request) => new Response(`api: ${new URL(request.url).pathname}`),
					},
					outboundService(request: Request) {
						return new URL(request.url).origin === WORKOS
							? fakeWorkos(request)
							: new Response("blocked by test", { status: 599 });
					},
				},
			};
		}),
	],
	test: { testTimeout: 30_000 },
});
