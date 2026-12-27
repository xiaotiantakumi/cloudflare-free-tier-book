import { env } from "cloudflare:workers";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { publishNaive } from "../bench/naive.ts";
import { blobKey, blobName, fileKey, INDEX_KEY, type NotesIndex } from "../src/notes/format.ts";
import { openFiles } from "../src/files/guard.ts";
import { bucketFiles } from "../src/files/worker.ts";
import { quotaDay, reserve, type Row, type Sql, usedToday } from "../src/quota.ts";
import { type Kv, type KV_LIMITS, openGate } from "../scripts/lib/gate.ts";
import {
	check,
	type Note,
	nothingSent,
	publish,
	type Stores,
	sweep,
} from "../scripts/lib/publish.ts";
import { Browser } from "./helpers.ts";

const sql: Sql = async (query, params) =>
	(
		await env.DB.prepare(query)
			.bind(...params)
			.all<Row>()
	).results;

/** 第10章の置き方。中身も全部 KV に置く。 */
const inKv = (kv: Kv, limits?: typeof KV_LIMITS): Stores => ({
	kv: openGate(kv, sql, limits),
	files: openFiles(bucketFiles(env.FILES), sql),
	placeOf: () => "kv",
});

/** いまの置き方。中身は R2、目次は KV に置く。 */
const inFiles = (kv: Kv): Stores => ({
	kv: openGate(kv, sql),
	files: openFiles(bucketFiles(env.FILES), sql),
});

type Counts = { put: number; delete: number; list: number };

/** 試験の Worker の KV を相手にし、本当に呼ばれた回数を外から数える。 */
function countedKv(limit = Infinity): { kv: Kv; counts: Counts } {
	const counts = { put: 0, delete: 0, list: 0 };
	let day = quotaDay();
	let today = 0;
	const kv: Kv = {
		async get(key) {
			const value = await env.NOTES.get(key, "arrayBuffer");
			return value && new Uint8Array(value);
		},
		async put(key, value, seconds) {
			// 公式の説明に基づく再現。UTC の0時に戻る。
			if (day !== quotaDay()) [day, today] = [quotaDay(), 0];
			if (today >= limit) throw new Error("KV の1日の書き込みの枠を超えました（再現）");
			today++;
			counts.put++;
			await env.NOTES.put(key, value, seconds ? { expirationTtl: seconds } : {});
		},
		async delete(key) {
			counts.delete++;
			await env.NOTES.delete(key);
		},
		async list(cursor) {
			counts.list++;
			const page = await env.NOTES.list({ limit: 5, cursor: cursor ?? null });
			return {
				keys: page.keys.map(({ name }) => name),
				...(!page.list_complete && { cursor: page.cursor }),
			};
		},
	};
	return { kv, counts };
}

async function blob(text: string, extension: string) {
	const bytes = new TextEncoder().encode(text);
	return { name: await blobName(bytes, extension), bytes };
}

/** 図が10枚のノート。版を変えると本文だけが変わる。 */
async function makeNote(slug: string, version = 1, figures = 10): Promise<Note> {
	const figs = [];
	for (let i = 1; i <= figures; i++) {
		figs.push({ file: `${i}.png`, blob: await blob(`${slug} 図${i}`, "png") });
	}
	return { slug, title: `題 ${slug}`, doc: await blob(`${slug} 第${version}版`, "txt"), figs };
}

// 保存した中身は同じファイルの試験どうしで残るので、毎回空にしてから始める。
beforeEach(async () => {
	for (const { name } of (await env.NOTES.list()).keys) await env.NOTES.delete(name);
	for (const { key } of (await env.FILES.list()).objects) await env.FILES.delete(key);
	await env.DB.batch(
		["quota_usage", "note_reads", "subscriptions"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("枠の帳簿", () => {
	it("上限まで取れて、超える分は1回分も取らない", async () => {
		await reserve(sql, "t1", 7, 10);
		await expect(reserve(sql, "t1", 4, 10)).rejects.toThrow("上限を超えます");
		expect(await usedToday(sql, "t1")).toBe(7);
		await reserve(sql, "t1", 3, 10);
		expect(await usedToday(sql, "t1")).toBe(10);
		await expect(reserve(sql, "t2", 11, 10)).rejects.toThrow("上限を超えます");
	});

	it("20個が同時に取りに来ても、上限を超えない", async () => {
		const results = await Promise.allSettled(
			Array.from({ length: 20 }, () => reserve(sql, "t3", 1, 9)),
		);
		expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(9);
	});

	it("日本時間の朝9時に、0から数え直しになる", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:59:59+09:00") });
		await reserve(sql, "t4", 10, 10);
		await expect(reserve(sql, "t4", 1, 10)).rejects.toThrow("上限を超えます");
		vi.setSystemTime(new Date("2026-12-26T09:00:00+09:00"));
		await reserve(sql, "t4", 1, 10);
		expect(await usedToday(sql, "t4")).toBe(1);
	});
});

describe("素直に作った版", () => {
	it("公開1回で12回書き、84回目の途中で止まって、図だけが新しくなる", async () => {
		const { kv, counts } = countedKv(1000);
		const note = await makeNote("naive");
		await publishNaive(note, {}, kv);
		expect(counts.put).toBe(12);
		for (let i = 2; i <= 83; i++) await publishNaive(note, {}, kv);
		expect(counts.put).toBe(996);

		const next = await makeNote("naive", 2);
		next.figs[0]!.blob = await blob("新しい図", "png");
		await expect(publishNaive(next, {}, kv)).rejects.toThrow("枠を超えました");
		expect(await env.NOTES.get("fig:naive:1.png")).toBe("新しい図");
		expect(await env.NOTES.get("body:naive")).toBe("naive 第1版");
	});
});

describe("公開のコマンド", () => {
	it("新しく公開で12回、本文だけ直して2回、変えなければ0回", async () => {
		const { kv, counts } = countedKv();
		const stores = inKv(kv);
		const sent = nothingSent();
		expect(await publish([await makeNote("a")], sent, stores)).toEqual({
			r2: 0,
			kv: 12,
			waiting: [],
		});
		expect(await publish([await makeNote("a", 2)], sent, stores)).toMatchObject({ kv: 2 });
		expect(await publish([await makeNote("a", 2)], sent, stores)).toMatchObject({ kv: 0 });
		// 図を1枚足すと、本文にも図の行が増える。図、本文、目次の3つ
		const more = await makeNote("a", 3, 11);
		expect(await publish([more], sent, stores)).toMatchObject({ kv: 3 });
		// 帳簿の数と、本当に呼ばれた回数が同じ
		expect(counts.put).toBe(17);
		expect(await usedToday(sql, "kv_write")).toBe(17);
	});

	it("10本の本文を1本ずつ直すと20回、まとめて直すと11回", async () => {
		const stores = inKv(countedKv().kv);
		const make = (version: number[]) => Promise.all(version.map((v, i) => makeNote(`n${i}`, v, 1)));
		const versions = Array.from({ length: 10 }, () => 1);
		const sent = nothingSent();
		await publish(await make(versions), sent, stores);
		let oneByOne = 0;
		for (let i = 0; i < 10; i++) {
			versions[i] = 2;
			oneByOne += (await publish(await make(versions), sent, stores)).kv;
		}
		expect(oneByOne).toBe(20);
		expect(await publish(await make(versions.map(() => 3)), sent, stores)).toMatchObject({
			kv: 11,
		});
	});

	it("枠に入る分だけ公開し、残りは前の版のまま、朝9時の後に続きから進む", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:50:00+09:00") });
		const { kv, counts } = countedKv(30);
		const stores = inKv(kv, { write: 30, delete: 30, list: 30 });
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores); // 12回
		// a の図は使い回せるので1回、b は11回、c は入らない
		const notes = [await makeNote("a", 2), await makeNote("b"), await makeNote("c")];
		expect(await publish(notes, sent, stores)).toEqual({ r2: 0, kv: 13, waiting: ["c"] });
		expect(Object.keys(sent.index)).toEqual(["a", "b"]);
		// もう一度動かしても、c は待ったまま。1回も書かない
		expect(await publish(notes, sent, stores)).toEqual({ r2: 0, kv: 0, waiting: ["c"] });

		vi.setSystemTime(new Date("2026-12-26T09:00:00+09:00"));
		expect(await publish(notes, sent, stores)).toEqual({ r2: 0, kv: 12, waiting: [] });
		expect(counts.put).toBe(37);
	});

	it("枠に入らないノートは、前の版が目次に残る", async () => {
		const stores = inKv(countedKv().kv, { write: 14, delete: 30, list: 30 });
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores);
		const before = sent.index.a;
		const next = await makeNote("a", 2);
		next.figs[0]!.blob = await blob("描き直した図1", "png");
		next.figs[1]!.blob = await blob("描き直した図2", "png");
		expect(await publish([next], sent, stores)).toEqual({ r2: 0, kv: 0, waiting: ["a"] });
		expect(await env.NOTES.get<NotesIndex>(INDEX_KEY, "json")).toEqual({ a: before });
	});

	it("途中で通信が切れても目次は前のままで、次は残りだけを送る", async () => {
		const { kv, counts } = countedKv();
		const stores = inKv(kv);
		const sent = nothingSent();
		const original = kv.put;
		kv.put = async (...args) => {
			if (counts.put === 5) throw new Error("通信が切れた");
			return original(...args);
		};
		// 控えは、1つ送るたびにファイルに残す
		const saved: number[] = [];
		stores.save = async () => void saved.push(sent.blobs.length);
		await expect(publish([await makeNote("a")], sent, stores)).rejects.toThrow("通信が切れた");
		expect(saved).toEqual([1, 2, 3, 4, 5]);
		expect(await env.NOTES.get(INDEX_KEY)).toBeNull();
		expect(sent.blobs).toHaveLength(5);
		kv.put = original;
		expect(await publish([await makeNote("a")], sent, stores)).toMatchObject({ kv: 7 });
	});

	it("使わなくなったものだけを、10分たってから消す", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T12:00:00+09:00") });
		const { kv, counts } = countedKv();
		const stores = inKv(kv);
		const sent = nothingSent();
		await publish([await makeNote("a"), await makeNote("b")], sent, stores);
		await publish([await makeNote("a", 2)], sent, stores);
		await expect(sweep(sent, stores)).rejects.toThrow("10分");
		vi.setSystemTime(new Date("2026-12-26T12:10:00+09:00"));
		// 消す前に控えから外す。逆だと、間で止めたとき、もうない中身を「送った」と覚え続ける
		const remove = kv.delete;
		kv.delete = async (key) => {
			expect(sent.blobs.map(blobKey)).not.toContain(key);
			await remove(key);
		};
		// a の古い本文と、b の全部
		expect(await sweep(sent, stores)).toEqual({ kv: 12, r2: 0, left: 0 });
		expect(counts.delete).toBe(12);
		for (const name of [sent.index.a!.doc, ...Object.values(sent.index.a!.figs)]) {
			expect(await env.NOTES.get(blobKey(name))).not.toBeNull();
		}
		expect(await check(sent, stores)).toEqual({ missing: [], unknown: [] });
	});

	it("目次を書いた直後に止めても、片づけで公開中の中身を消さない", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T12:00:00+09:00") });
		const stores = inFiles(countedKv().kv);
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores);
		// 新しい本文と目次は置けたが、控えの目次を書く前に止まったことにする
		const before = { index: sent.index, indexAt: sent.indexAt };
		await publish([await makeNote("a", 2)], sent, stores);
		Object.assign(sent, before);
		vi.setSystemTime(new Date("2026-12-26T12:20:00+09:00"));
		await expect(sweep(sent, stores)).rejects.toThrow("10分");
		vi.setSystemTime(new Date("2026-12-26T12:30:00+09:00"));
		expect(await sweep(sent, stores)).toEqual({ kv: 0, r2: 1, left: 0 });
		const live = await env.NOTES.get<NotesIndex>(INDEX_KEY, "json");
		const doc = await env.FILES.get(fileKey(live!.a!.doc));
		expect(await doc?.text()).toBe("a 第2版");
	});

	it("直してすぐ元に戻したとき、KV が前の目次を返しても、目次を書き直す", async () => {
		const { kv } = countedKv();
		const stores = inFiles(kv);
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores);
		const old = await kv.get(INDEX_KEY);
		await publish([await makeNote("a", 2)], sent, stores);
		const original = kv.get;
		kv.get = async (key) => (key === INDEX_KEY ? old : original(key));
		const result = await publish([await makeNote("a")], sent, stores);
		expect(result).toEqual({ kv: 1, r2: 0, waiting: [] });
		const live = await env.NOTES.get<NotesIndex>(INDEX_KEY, "json");
		const doc = await env.FILES.get(fileKey(live!.a!.doc));
		expect(await doc?.text()).toBe("a 第1版");
	});

	it("突き合わせで、消えたものと、控えにないものが分かる", async () => {
		const { kv, counts } = countedKv();
		const stores = inKv(kv);
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores);
		await env.NOTES.delete(blobKey(sent.index.a!.doc));
		await env.NOTES.put("memo", "手で書いた");
		expect(await check(sent, stores)).toEqual({
			missing: [blobKey(sent.index.a!.doc)],
			unknown: ["memo"],
		});
		// 一覧は1ページごとに1回と数える
		expect(await usedToday(sql, "kv_list")).toBe(counts.list);
	});
});

describe("ノートを読む", () => {
	async function paidMember(): Promise<Browser> {
		const browser = new Browser();
		await browser.login();
		await env.DB.prepare(
			"INSERT INTO subscriptions (id, user_id, status, access_until, synced_at) VALUES ('sub_t', 'user_A', 'active', 9999999999, 0)",
		).run();
		return browser;
	}

	it("有料会員は、一覧、本文、図を読める。読んだ印は1回だけ書く", async () => {
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, inFiles(countedKv().kv));
		await env.NOTES.put("notice", "今夜22時から点検");
		const browser = await paidMember();
		expect(await (await browser.request("/api/notes")).json()).toEqual({
			notes: [{ slug: "a", title: "題 a", read: false }],
			notice: "今夜22時から点検",
		});
		const note = await (await browser.request("/api/notes/a")).json<any>();
		expect(note).toMatchObject({ title: "題 a", text: "a 第1版" });
		await browser.request("/api/notes/a");
		const { results } = await env.DB.prepare("SELECT * FROM note_reads").all();
		expect(results).toEqual([{ slug: "a", user_id: "user_A" }]);

		const figure = await browser.request(`/api/figures/${note.figs["1.png"]}`);
		expect(await figure.text()).toBe("a 図1");
		expect(figure.headers.get("Content-Type")).toBe("image/png");
		expect(figure.headers.get("Cache-Control")).toContain("private");
	});

	it("未ログインと無料会員には、一覧も本文も図も渡さない", async () => {
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, inFiles(countedKv().kv));
		const paths = ["/api/notes", "/api/notes/a", `/api/figures/${sent.index.a!.figs["1.png"]}`];
		const stranger = new Browser();
		const free = new Browser();
		await free.login();
		for (const path of paths) {
			expect((await stranger.request(path)).status).toBe(401);
			expect((await free.request(path)).status).toBe(403);
		}
	});

	it("ない名前と、形の違う名前は 404", async () => {
		const browser = await paidMember();
		const doc = "0".repeat(32);
		for (const path of [
			"notes/zzz",
			"notes/constructor",
			`figures/${doc}.png`,
			`figures/${doc}.txt`,
			"figures/index",
		]) {
			expect((await browser.request(`/api/${path}`)).status, path).toBe(404);
		}
	});
});
