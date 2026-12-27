import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { dayInJapan } from "../src/drill.ts";
import units from "../public/units.json";
import { questions } from "../src/questions.ts";
import { addUser, Browser, fake, signed } from "./helpers.ts";

let counter = 0;

/** 時計を止めてから使うときは、その時刻に発行した JWT を持たせる。 */
async function member(issuedAt?: number) {
	const userId = `user_drill${++counter}`;
	const browser = new Browser();
	if (issuedAt === undefined) {
		await fake("set", { userId });
		await browser.login();
	} else {
		const iat = issuedAt / 1000;
		await addUser(userId);
		browser.cookies.set("__Host-at", await signed({ sub: userId, iat, exp: iat + 300 }));
	}
	const open = (id: string) => browser.open(id);
	const answer = (id: string, choice: unknown) => browser.answer(id, choice);
	const left = async () => (await (await browser.request("/api/me")).json<any>()).left;
	return { userId, browser, open, answer, left };
}

const ids = questions.map(({ id }) => id);
const plays = async (userId: string) =>
	(await env.DB.prepare("SELECT * FROM plays WHERE user_id = ?").bind(userId).all()).results;

afterEach(() => {
	vi.useRealTimers();
});

describe("1日10問", () => {
	it("10問までは開け、11問目は 403。残りの数が合う", async () => {
		const { open, left } = await member();
		expect(await left()).toBe(10);
		for (const [i, id] of ids.slice(0, 10).entries()) {
			const response = await open(id);
			expect(response.status).toBe(200);
			expect((await response.json<any>()).left).toBe(9 - i);
		}
		const over = await open(ids[10]!);
		expect(over.status).toBe(403);
		expect(await over.json()).toEqual({ error: "daily_limit" });
		expect(await left()).toBe(0);
	});

	it("同時に12問開いても、開けるのは10問だけ", async () => {
		const { userId, open } = await member();
		const responses = await Promise.all(ids.map((id) => open(id)));
		expect(responses.filter((response) => response.ok)).toHaveLength(10);
		expect(await plays(userId)).toHaveLength(10);
	});

	it("同じ問題を開き直しても枠は減らず、使い切ったあとも読み直せる", async () => {
		const { open, left } = await member();
		await open("q01");
		await open("q01");
		expect(await left()).toBe(9);
		for (const id of ids.slice(1, 10)) await open(id);
		expect((await open("q01")).status).toBe(200);
		expect((await open("q11")).status).toBe(403);
	});

	it("ほかの人の回数とは混ざらない", async () => {
		const first = await member();
		for (const id of ids.slice(0, 10)) await first.open(id);
		const second = await member();
		expect(await second.left()).toBe(10);
	});

	it("日本時間の午前0時に、また10問開けるようになる", async () => {
		expect(dayInJapan(Date.parse("2026-12-26T14:59:59Z"))).toBe("2026-12-26");
		expect(dayInJapan(Date.parse("2026-12-26T15:00:00Z"))).toBe("2026-12-27");

		const night = Date.parse("2027-02-01T14:58:00Z");
		vi.useFakeTimers({ toFake: ["Date"], now: night });
		const { open, left } = await member(night);
		for (const id of ids.slice(0, 10)) await open(id);
		expect(await left()).toBe(0);
		vi.setSystemTime(Date.parse("2027-02-01T15:00:00Z"));
		expect(await left()).toBe(10);
	});
});

describe("解答", () => {
	it("開いた時点では答えを渡さず、解答すると答えと解説を返す", async () => {
		const { open, answer } = await member();
		const { questions: opened } = await (await open("q01")).json<any>();
		expect(Object.keys(opened[0]).sort()).toEqual(["choices", "id", "text", "topic"]);
		expect(await (await answer("q01", 2)).json()).toEqual({
			results: [{ id: "q01", correct: true, answer: 2, explanation: questions[0]!.explanation }],
		});
	});

	it("誰でも読める単元の一覧は、問題と合っていて、問題文と答えを含まない", () => {
		expect(units).toEqual(questions.map(({ id, topic }) => ({ id, topic })));
	});

	it("答えを見てから正解を送り直しても、最初の記録は変わらない", async () => {
		const { userId, open, answer } = await member();
		await open("q01");
		const correct = async (choice: number) =>
			(await (await answer("q01", choice)).json<any>()).results[0].correct;
		expect(await correct(0)).toBe(false);
		expect(await correct(2)).toBe(false);
		expect(await plays(userId)).toMatchObject([{ question_id: "q01", correct: 0 }]);
	});

	it("開いていない問題に答えて、答えだけを聞き出すことはできない", async () => {
		const { answer } = await member();
		const response = await answer("q01", 0);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "open_first" });
	});

	it("日付が変わる前に開いた問題には、変わったあとでも答えられる", async () => {
		const night = Date.parse("2027-02-03T14:58:00Z");
		vi.useFakeTimers({ toFake: ["Date"], now: night });
		const { userId, open, answer } = await member(night);
		await open("q01");
		vi.setSystemTime(Date.parse("2027-02-03T15:01:00Z"));
		expect((await answer("q01", 2)).status).toBe(200);
		expect(await plays(userId)).toMatchObject([{ day: "2027-02-03", correct: 1 }]);
	});

	it("昨日と今日の両方で開いた問題は、今日の行だけに記録する", async () => {
		const night = Date.parse("2027-02-05T14:58:00Z");
		vi.useFakeTimers({ toFake: ["Date"], now: night });
		const { userId, open, answer } = await member(night);
		await open("q01");
		vi.setSystemTime(Date.parse("2027-02-05T15:01:00Z"));
		await open("q01");
		await answer("q01", 2);
		expect(await plays(userId)).toMatchObject([
			{ day: "2027-02-05", correct: null },
			{ day: "2027-02-06", correct: 1 },
		]);
	});

	it.each([4, -1, 1.5, "2", null, undefined])("選択肢にない %j は 400", async (choice) => {
		const { open, answer } = await member();
		await open("q01");
		expect((await answer("q01", choice)).status).toBe(400);
	});

	it("JSON でない本文は 400、ない問題は 404", async () => {
		const { browser, open } = await member();
		expect((await browser.send("/api/questions/answer", "{")).status).toBe(400);
		expect((await open("q99")).status).toBe(404);
	});
});

describe("入口", () => {
	it("ログインしていない人と、利用を止めた人には開かせない", async () => {
		const visitor = new Browser();
		expect((await visitor.request("/api/me")).status).toBe(401);
		expect((await visitor.open("q01")).status).toBe(401);
		expect((await visitor.answer("q01", 0)).status).toBe(401);

		const { userId, open } = await member();
		await addUser(userId, "suspended");
		expect((await open("q01")).status).toBe(403);
		expect(await plays(userId)).toEqual([]);
	});

	it("別サイトから、他人の枠を減らすことはできない", async () => {
		const { userId, browser } = await member();
		const response = await browser.post("/api/questions/open", "https://evil.example");
		expect(response.status).toBe(403);
		expect(await plays(userId)).toEqual([]);
	});
});
