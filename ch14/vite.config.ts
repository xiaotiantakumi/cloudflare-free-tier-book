import workersLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(({ mode }) => ({
	// 公開するときの画面のファイルは、フロントだけが持つ。
	publicDir: mode === "fake" || mode === "development" ? "public" : false,
	// 偽物で動かすときは、Cloudflare につながない。AI のためのログインも要らなくなる。
	plugins: [cloudflare({ remoteBindings: mode !== "fake" })],
	fmt: { useTabs: true },
	lint: {
		extends: [workersLint],
		env: workersLint.env,
		ignorePatterns: workersLint.ignorePatterns,
		options: { typeAware: true, typeCheck: true },
		// 書き方の好みに関する規則は、紙面で読みやすい形を優先して外す。
		rules: {
			"@nkzw/no-instanceof": "off",
			curly: "off",
			"import/consistent-type-specifier-style": "off",
			"typescript/array-type": "off",
			"typescript/no-unsafe-type-assertion": "off",
		},
		overrides: [
			{
				// 試験と偽の発行者と道具は、わざと壊れた値を作り、画面にも出力する。型の規則をゆるめる。
				files: ["test/**", "fake/**", "bench/**", "scripts/**", "front/test/**"],
				rules: {
					"no-console": "off",
					"no-promise-executor-return": "off",
					"quality/no-unknown-returns": "off",
					"quality/no-unsafe-dictionary-type": "off",
					"typescript/no-explicit-any": "off",
					"typescript/no-misused-promises": "off",
					"typescript/no-non-null-assertion": "off",
					"typescript/no-unnecessary-type-assertion": "off",
					"typescript/no-unsafe-argument": "off",
					"typescript/no-unsafe-assignment": "off",
					"typescript/no-unsafe-call": "off",
					"typescript/no-unsafe-member-access": "off",
					"typescript/no-unsafe-return": "off",
					"typescript/use-unknown-in-catch-callback-variable": "off",
					"unicorn/consistent-function-scoping": "off",
					"unicorn/prefer-string-raw": "off",
				},
			},
			{
				// `import * as entrypoint` lets defineConfig infer the Worker's types.
				// cf only reads the entrypoint's path and doesn't load the module.
				files: ["cloudflare.config.ts"],
				rules: { "import/no-namespace": "off" },
			},
			{
				// Workers Logs captures console output from the Worker.
				files: ["src/**", "front/src/**"],
				rules: {
					"no-console": ["error", { allow: ["log", "warn", "error"] }],
				},
			},
		],
	},
}));
