import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vite-plus/test";
import { dispatch, due, inOrder } from "../src/dispatch.ts";
import { cleanup, takeMailSlot } from "../src/jobs.ts";

const utc = (text: string) => Date.parse(`2026-12-26T${text}Z`);

beforeEach(async () => {
	await env.DB.batch([
		env.DB.prepare("DELETE FROM drafts"),
		env.DB.prepare("DELETE FROM mail_count"),
	]);
});

test("時刻で仕事を選ぶ", () => {
	expect(due(utc("18:30:00"))).toEqual(["reconcile"]);
	expect(due(utc("23:00:00"))).toEqual(["summary"]);
	expect(due(utc("04:15:00"))).toEqual(["cleanup"]);
	expect(due(utc("04:00:00"))).toEqual([]);
});

test("1日96回のうち、仕事があるのは26回", () => {
	const ticks = Array.from({ length: 96 }, (_, i) => utc("00:00:00") + i * 15 * 60 * 1000);
	expect(ticks.filter((tick) => due(tick).length > 0)).toHaveLength(26);
});

test("1つが失敗しても、次が動く", async () => {
	const ran: string[] = [];
	const done = await dispatch(utc("18:30:00"), {
		reconcile: async () => {
			throw new Error("stripe_down");
		},
	});
	expect(done).toEqual([{ name: "reconcile", ok: false }]);
	await dispatch(utc("23:00:00"), { summary: async () => void ran.push("summary") });
	expect(ran).toEqual(["summary"]);
});

test("仕事の名前を打ち間違えたら、成功と記録しない", async () => {
	const done = await dispatch(utc("18:30:00"), { reconsile: async () => {} });
	expect(done).toEqual([{ name: "reconcile", ok: false }]);
});

test("1つの枠に入れた処理も、1つが失敗したら次へ進み、枠の結果は失敗になる", async () => {
	const ran: string[] = [];
	const reconcile = inOrder({
		stripe: async () => {
			throw new Error("stripe_down");
		},
		usage: async () => void ran.push("usage"),
	});
	const done = await dispatch(utc("18:30:00"), { reconcile });
	expect(ran).toEqual(["usage"]);
	expect(done).toEqual([{ name: "reconcile", ok: false }]);
});

async function fill(rows: number) {
	await env.DB.prepare(
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
		 INSERT INTO drafts (id, expires_at) SELECT i, 2000000000 FROM n`,
	)
		.bind(rows)
		.run();
}

test("索引がないと、消すものが0件でも全部の行を読む", async () => {
	await fill(10_000);
	const withIndex = await cleanup(1000);
	await env.DB.prepare("DROP INDEX drafts_expiry").run();
	const without = await cleanup(1000);
	await env.DB.prepare("CREATE INDEX drafts_expiry ON drafts (expires_at)").run();
	console.log({ without, withIndex });
	expect(without).toEqual({ deleted: 0, rowsRead: 10_001 });
	expect(withIndex.rowsRead).toBeLessThan(10);
});

test("消すのは、決めた件数まで", async () => {
	await fill(10);
	expect((await cleanup(3_000_000_000, 4)).deleted).toBe(4);
});

test("メールは1日の上限で止まる", async () => {
	const sent = await Promise.all(Array.from({ length: 8 }, () => takeMailSlot(5)));
	expect(sent.filter(Boolean)).toHaveLength(5);
});
