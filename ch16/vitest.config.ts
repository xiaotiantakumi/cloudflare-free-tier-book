import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					NOTIFY_KEY: "test-key",
					MAX_USERS: "3",
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
				},
				// 外への通信は全部ここに来る。偽の支払いの会社は、契約1件を返す。
				outboundService: () => Response.json([{ userId: "u1", paidUntil: 2_000_000_000 }]),
			},
		})),
	],
	test: { setupFiles: ["./test/setup.ts"] },
});
