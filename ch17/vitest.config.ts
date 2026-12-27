import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			// 試験は Cloudflare につながない。書かないと、AI の部品のためにログインを求める。
			remoteBindings: false,
			miniflare: {
				bindings: {
					NOTIFY_URL: "https://notify.test/hook",
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
				},
			},
		})),
	],
	test: { setupFiles: ["./test/setup.ts"] },
});
