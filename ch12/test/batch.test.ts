import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { questions } from "../src/questions.ts";
import { Browser, fake, fakeStripe } from "./helpers.ts";

let counter = 0;
const ids = questions.map(({ id }) => id);

async function member() {
	const userId = `user_batch${++counter}`;
	await fake("set", { userId });
	const browser = new Browser();
	await browser.login();
	return { browser, userId };
}

const plays = async (userId: string) =>
	(
		await env.DB.prepare("SELECT question_id AS id, correct FROM plays WHERE user_id = ?")
			.bind(userId)
			.all<{ id: string; correct: number | null }>()
	).results;

describe("まとめて開く、まとめて答える", () => {
	it("10問を1回で開き、1回で採点する", async () => {
		const { browser, userId } = await member();
		const opened = await (await browser.open(...ids.slice(0, 10))).json<any>();
		expect(opened.questions).toHaveLength(10);
		expect(opened.left).toBe(0);

		const answers = Object.fromEntries(ids.slice(0, 10).map((id) => [id, 2]));
		const { results } = await (
			await browser.send("/api/questions/answer", { answers })
		).json<any>();
		expect(results).toHaveLength(10);
		const right = questions.slice(0, 10).filter(({ answer }) => answer === 2).length;
		expect(results.filter((result: any) => result.correct)).toHaveLength(right);
		expect((await plays(userId)).filter(({ correct }) => correct === 1)).toHaveLength(right);
	});

	it("残りが3問なら、送った順に3問だけ開く。開き直しは数えない", async () => {
		const { browser, userId } = await member();
		await browser.open(...ids.slice(0, 7));
		const response = await browser.open("q01", "q12", "q11", "q10", "q09", "q12");
		const { questions: opened, left } = await response.json<any>();
		expect(opened.map(({ id }: any) => id)).toEqual(["q01", "q12", "q11", "q10"]);
		expect(left).toBe(0);
		expect(await plays(userId)).toHaveLength(10);
		expect((await browser.open("q09")).status).toBe(403);
	});

	it("12問をまとめて送る要求が同時に3つ来ても、開けるのは10問", async () => {
		const { browser, userId } = await member();
		await Promise.all([1, 2, 3].map(() => browser.open(...ids.toReversed())));
		expect(await plays(userId)).toHaveLength(10);
	});

	it("通信が切れて同じ解答を送り直しても、記録は変わらず、同じ結果が返る", async () => {
		const { browser, userId } = await member();
		await browser.open("q01", "q02");
		const send = async (answers: object) =>
			(await browser.send("/api/questions/answer", { answers })).json();
		const first = await send({ q01: 0, q02: 2 });
		const before = await plays(userId);
		expect(await send({ q01: 0, q02: 2 })).toEqual(first);
		// 答えを見てから、正解に変えて送り直しても同じ
		expect(await send({ q01: 2, q02: 2 })).toEqual(first);
		expect(await plays(userId)).toEqual(before);
	});

	it("開いていない問題を混ぜても、その答えは返さない", async () => {
		const { browser } = await member();
		await browser.open("q01");
		const response = await browser.send("/api/questions/answer", { answers: { q01: 2, q05: 1 } });
		const { results } = await response.json<any>();
		expect(results.map(({ id }: any) => id)).toEqual(["q01"]);
	});

	it.each([
		{ ids: [] },
		{ ids: "q01" },
		{ ids: Array.from({ length: 21 }, () => "q01") },
		{ ids: ["q01", "q99"] },
		{ ids: [null] },
		null,
	])("おかしな頼み方 %j は 404", async (body) => {
		const { browser, userId } = await member();
		expect((await browser.send("/api/questions/open", body)).status).toBe(404);
		expect(await plays(userId)).toEqual([]);
	});
});

describe("D1 にまとめて送る", () => {
	it("3つのうち1つが失敗すると、成功するはずの2つも書かれない", async () => {
		const add = (id: string, status: string) =>
			env.DB.prepare("INSERT INTO users (id, status, created_at) VALUES (?, ?, 0)").bind(
				id,
				status,
			);
		await expect(
			env.DB.batch([
				add("batch_a", "active"),
				add("batch_b", "ない状態"),
				add("batch_c", "active"),
			]),
		).rejects.toThrow("CHECK constraint failed");
		const { results } = await env.DB.prepare("SELECT id FROM users WHERE id LIKE 'batch_%'").all();
		expect(results).toEqual([]);
	});
});

describe("支払いから戻った画面", () => {
	it("通知が届いていなくても、1回聞けば有料になっている", async () => {
		const { browser } = await member();
		const location = (await browser.checkout()).headers.get("Location")!;
		const refresh = async () => (await browser.post("/api/billing/refresh")).json();
		expect(await refresh()).toEqual({ paid: false });
		await fakeStripe("complete", { session: location.split("/").at(-1) });
		expect(await refresh()).toEqual({ paid: true });
	});

	it("支払い画面を開いたことがない人は、Stripe にも聞かずに false", async () => {
		const { browser } = await member();
		const calls = async () => (await fakeStripe("state")).requests.length;
		const before = await calls();
		expect(await (await browser.post("/api/billing/refresh")).json()).toEqual({ paid: false });
		expect(await calls()).toBe(before);
	});
});
