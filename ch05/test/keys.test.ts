import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { generateKeyPair, SignJWT } from "jose";
import { verifyAccessToken } from "../src/auth/verify.ts";
import { addUser, Browser, fake, signed } from "./helpers.ts";

beforeAll(() => addUser("user_A"));
afterEach(() => {
	vi.useRealTimers();
});

/** 時計を、試験を始めた今から何秒か先に進める。 */
function later(seconds: number): void {
	vi.useRealTimers();
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + seconds * 1000 });
}

const jwksRequests = async () => (await fake("stats")).jwksRequests as number;

it("鍵の取得は最初の1回だけで、続く100回の検証では取りに行かない", async () => {
	const token = await signed();
	for (let i = 0; i < 100; i++) await verifyAccessToken(token);
	expect(await jwksRequests()).toBe(1);
});

it("知らない鍵の名前を50回送られても、30秒の間は取り直さない", async () => {
	const { privateKey } = await generateKeyPair("RS256");
	const before = await jwksRequests();
	for (let i = 0; i < 50; i++) {
		const token = await new SignJWT({})
			.setProtectedHeader({ alg: "RS256", kid: `x${i}` })
			.sign(privateKey);
		await expect(verifyAccessToken(token)).rejects.toThrow("unknown_key");
	}
	expect((await jwksRequests()) - before).toBe(0);
});

it("鍵が入れ替わると、取り直せるようになるまで本物も通らず、その後は通る", async () => {
	later(60); // 最後の取得から30秒以上たった状態にする
	await verifyAccessToken(await signed());
	await fake("rotate-key", {});
	const token = await signed();
	const before = await jwksRequests();
	await verifyAccessToken(token); // 知らない鍵なので、1回だけ取り直して通る
	expect((await jwksRequests()) - before).toBe(1);

	// 取り直した直後にもう一度入れ替わると、30秒は通らない
	await fake("rotate-key", {});
	const next = await signed();
	await expect(verifyAccessToken(next)).rejects.toThrow("unknown_key");
	later(91);
	expect(await verifyAccessToken(next)).toEqual({ userId: "user_A", sessionId: "session_x" });
});

it("鍵の入れ替え直後に古い鍵の JWT で来た人は、更新を通って新しい JWT をもらう", async () => {
	const browser = new Browser();
	await browser.login();
	await fake("rotate-key", {});
	later(150);
	// 新しい鍵で取り直させて、古い鍵を手元から消す
	await verifyAccessToken(await signed());
	const me = await browser.request("/api/me");
	expect(me.status).toBe(200);
	expect(browser.setCookieHeaders).toHaveLength(2);
});

it("更新でもらった新しい JWT の鍵がまだ手元にないときは、ログアウトさせずに待ってもらう", async () => {
	const browser = new Browser();
	later(200);
	await fake("rotate-key", {});
	await verifyAccessToken(await signed()); // 鍵を取り直した直後の状態にする
	await browser.login();
	browser.cookies.set("__Host-at", await signed({}, -60));
	await fake("rotate-key", {});
	const old = browser.cookies.get("__Host-rt");
	const during = await browser.request("/api/me");
	expect(during.status).toBe(503);
	// 更新でもらったトークンは、待ってもらう間も捨てずに Cookie へ入れておく。
	expect(browser.cookies.get("__Host-rt")).not.toBe(old);
	later(231);
	expect((await browser.request("/api/me")).status).toBe(200);
});
