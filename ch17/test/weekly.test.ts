import { expect, test } from "vite-plus/test";
import { secretLines, weekly } from "../tools/weekly.ts";

// 試験のための作り物。続けて書くと、点検の道具や GitHub が本物と見なすので、分けて組み立てる。
const fake = ["sk", "live", "0".repeat(24)].join("_");

/** npm audit が、何も見つけなかったときの形。 */
const clean = { vulnerabilities: {} };

test("鍵らしい行があれば渡さない。値は出さない", () => {
	const diff = `+const a = 1;\n+const key = "${fake}";`;
	expect(() => weekly(clean, diff)).toThrow("差分の 2 行目");
	expect(() => weekly(clean, diff)).not.toThrow(fake);
});

test("脆弱性は、名前と重さだけ", () => {
	const audit = { vulnerabilities: { demo: { severity: "high", isDirect: true, via: ["x"] } } };
	expect(weekly(audit, "+const a = 1;")).toContain("demo: high（直接の依存）");
});

test.each([
	"CLOUDFLARE_API_TOKEN",
	"CF_READ_TOKEN",
	"CF_WRITE_TOKEN",
	"WORKOS_API_KEY",
	"STRIPE_KEY",
	"STRIPE_WEBHOOK_SECRET",
	"TURNSTILE_SECRET",
	"COOKIE_KEY",
	"NOTIFY_KEY",
])("名前の前に何か付いていても見つける: %s", (name) => {
	expect(secretLines(`+${[name, "x".repeat(32)].join("=")}`)).toEqual([1]);
});

test("知らせの送り先の URL も渡さない", () => {
	const url = ["https:", "", "chat.example", "hook", "x".repeat(16)].join("/");
	expect(secretLines(`+${["NOTIFY_URL", url].join("=")}`)).toEqual([1]);
});

test("設定ファイルで秘密の名前を宣言しただけの行は、止めない", () => {
	expect(secretLines("+STRIPE_WEBHOOK_SECRET: bindings.secret(),")).toEqual([]);
});

test("npm audit が失敗していたら、「なし」と書かずに止める", () => {
	const failed = JSON.parse('{"error":{"code":"ENOLOCK"}}');
	expect(() => weekly(failed, "+const a = 1;")).toThrow("npm audit が失敗");
	expect(weekly(clean, "+const a = 1;")).toContain("## 依存の脆弱性\nなし");
});
