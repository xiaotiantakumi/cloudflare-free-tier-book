// フロントの Worker が、API の Worker に何を通し、何を通さないか。
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import routes from "../../src/index.ts?raw";

/** 住所の一部が変わる入口。 */
const FIGURE = `GET /api/figures/${"0".repeat(32)}.webp`;
const MORE = ["GET /api/notes/percent", FIGURE];

let api: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	api = vi.spyOn(env.API, "fetch");
});
afterEach(() => {
	vi.restoreAllMocks();
});

const send = (call: string, token?: string) => {
	const [method, path] = call.split(" ");
	return exports.default.fetch(
		new Request(`https://drill.test${path}`, {
			method,
			headers: token ? { Cookie: `__Host-at=${token}` } : {},
		}),
	);
};

/** 偽の WorkOS に、署名の正しい JWT を作らせる。 */
async function signed(sub: string, seconds = 300): Promise<string> {
	const response = await fetch(`${env.WORKOS_API}/__fake/sign`, {
		method: "POST",
		body: JSON.stringify({ claims: { sub, sid: "session_x" }, seconds }),
	});
	return (await response.json<{ token: string }>()).token;
}

it("API の入口は、全部フロントの一覧に載っている", async () => {
	// 手元では1つの Worker で動かすので、足し忘れには、ここで気づく。
	const token = await signed("user_all");
	const listed = [...routes.matchAll(/case "((?:GET|POST) [^"]+)"/g)].map(([, call]) => call);
	expect(listed.length).toBeGreaterThan(8);
	for (const call of [...listed, ...MORE]) {
		expect([call, (await send(call, token)).status]).toEqual([call, 200]);
	}
});

it("一覧にない住所は、ログインしていても API に届かない", async () => {
	const token = await signed("user_list");
	for (const call of ["GET /api/admin", "GET /api/.env", "DELETE /api/me", "GET /auth/debug"]) {
		expect((await send(call, token)).status).toBe(404);
	}
	expect(api).not.toHaveBeenCalled();
});

it("JWT がない、でたらめ、書き換えたものは、API に届かない", async () => {
	const [head, body] = (await signed("user_forged")).split(".");
	for (const token of [undefined, "abc", `${head}.${body}.AAAA`]) {
		expect((await send("GET /api/me", token)).status).toBe(401);
	}
	expect(api).not.toHaveBeenCalled();
});

it("ログインの入口と Stripe の通知は、JWT がなくても通す", async () => {
	for (const call of ["GET /auth/login", "POST /api/stripe/webhook"]) {
		expect((await send(call)).status).toBe(200);
	}
	expect(api).toHaveBeenCalledTimes(2);
});

it("期限切れの JWT は通す。更新は API の側がする", async () => {
	expect((await send("GET /api/me", await signed("user_late", -60))).status).toBe(200);
});

it("1人が60回を超えたら止まる。ほかの人は止まらない", async () => {
	const [busy, calm] = [await signed("user_busy"), await signed("user_calm")];
	for (let i = 0; i < 60; i++) expect((await send("GET /api/me", busy)).status).toBe(200);
	expect((await send("GET /api/me", busy)).status).toBe(503);
	expect(api).toHaveBeenCalledTimes(60);
	expect((await send("GET /api/me", calm)).status).toBe(200);
});

it("図は別に数えるので、60回を超えても、ほかの入口が止まらない", async () => {
	const reader = await signed("user_reader");
	for (let i = 0; i < 61; i++) expect((await send(FIGURE, reader)).status).toBe(200);
	expect((await send("GET /api/me", reader)).status).toBe(200);
});
