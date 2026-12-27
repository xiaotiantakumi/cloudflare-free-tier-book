import workersLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: { useTabs: true },
	lint: {
		extends: [workersLint],
		env: workersLint.env,
		ignorePatterns: workersLint.ignorePatterns,
		options: { typeAware: true, typeCheck: true },
		rules: {
			curly: "off",
			"import/consistent-type-specifier-style": "off",
			"typescript/array-type": "off",
			"typescript/no-unsafe-type-assertion": "off",
		},
		overrides: [
			{
				files: ["test/**", "tools/**"],
				rules: {
					"no-console": "off",
					"typescript/no-non-null-assertion": "off",
					"typescript/no-unsafe-argument": "off",
					"unicorn/consistent-function-scoping": "off",
				},
			},
			{ files: ["cloudflare.config.ts"], rules: { "import/no-namespace": "off" } },
			{
				files: ["src/**"],
				rules: { "no-console": ["error", { allow: ["log", "warn", "error"] }] },
			},
		],
	},
});
