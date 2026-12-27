import { env } from "cloudflare:workers";
import { base64url } from "jose";
import { afterEach, expect, it } from "vite-plus/test";
import { seal, unseal } from "../src/auth/seal.ts";
import { Browser, signed } from "./helpers.ts";

const OLD = env.COOKIE_KEY;
const NEW = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const setKey = (value: string) => Object.assign(env, { COOKIE_KEY: value });

afterEach(() => {
	setKey(OLD);
});

/** JWT の期限が切れた状態で開く。更新用の Cookie が読めなければ 401 になる。 */
async function visit(browser: Browser): Promise<number> {
	browser.cookies.set("__Host-at", await signed({}, -60));
	return (await browser.request("/api/me")).status;
}

it("閉じるのは1本目の鍵、開けるのは両方の鍵", async () => {
	const before = await seal("値", "label", OLD);
	const after = await seal("値", "label", `${NEW},${OLD}`);
	expect(await unseal(before, "label", `${NEW},${OLD}`)).toBe("値");
	expect(await unseal(after, "label", NEW)).toBe("値");
	expect(await unseal(after, "label", OLD)).toBeUndefined();
	expect(await unseal(before, "ほかの名前", `${NEW},${OLD}`)).toBeUndefined();
});

it("3段階で入れ替えると、ログインしたままの人が締め出されない", async () => {
	const browser = new Browser();
	await browser.login();
	for (const step of [`${OLD},${NEW}`, `${NEW},${OLD}`, NEW]) {
		setKey(step);
		expect(await visit(browser)).toBe(200);
	}
	// 新しい鍵で書き直されているので、古い鍵ではもう開かない
	setKey(OLD);
	expect(await visit(browser)).toBe(401);
});

it("【比較】1本のまま差し替えると、全員がログインし直しになる", async () => {
	const browser = new Browser();
	await browser.login();
	setKey(NEW);
	expect(await visit(browser)).toBe(401);
});

it("【比較】いきなり新しい鍵で閉じ始めると、設定が行き渡る前の古い Worker では開かない", async () => {
	const browser = new Browser();
	await browser.login();
	setKey(`${NEW},${OLD}`); // 先に切り替わった拠点が、新しい鍵で閉じる
	expect(await visit(browser)).toBe(200);
	setKey(OLD); // まだ切り替わっていない拠点に届く
	expect(await visit(browser)).toBe(401);
});
