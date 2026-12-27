import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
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
			return {
				config: true,
				miniflare: {
					bindings: { ...vars, TEST_MIGRATIONS: await readD1Migrations("./migrations") },
					// Worker から外への通信は全部ここに来る。本物の WorkOS には届かない。
					outboundService(request: Request) {
						return new URL(request.url).origin === vars.WORKOS_API
							? fakeWorkos(request)
							: new Response("blocked by test", { status: 599 });
					},
				},
			};
		}),
	],
	// 遅い PC でも途中で打ち切られないように、1件の上限を既定の5秒から延ばす。
	test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000 },
});
