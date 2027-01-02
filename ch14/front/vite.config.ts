import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(({ mode }) => ({
	// 画面のファイルは、フロントの Worker が配る。
	publicDir: "../public",
	plugins: [cloudflare({ remoteBindings: mode !== "fake" })],
}));
