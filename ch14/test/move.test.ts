import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { archiveEvents, archiveKey } from "../src/files/archive.ts";
import { openFiles } from "../src/files/guard.ts";
import { bucketFiles, workerFiles, workerSql } from "../src/files/worker.ts";
import { readBlob } from "../src/notes/blobs.ts";
import { blobKey, blobName, fileKey } from "../src/notes/format.ts";
import { type Kv, KV_LIMITS, openGate } from "../scripts/lib/gate.ts";
import { copyToFiles, drainKv } from "../scripts/lib/move.ts";
import {
	check,
	type Note,
	nothingSent,
	publish,
	type Stores,
	sweep,
} from "../scripts/lib/publish.ts";

/** 本当に届いた回数を外から数える、KV と R2。 */
function open(limits = KV_LIMITS) {
	const counts = { kvPut: 0, kvDelete: 0, r2Put: 0 };
	const kv: Kv = {
		async get(key) {
			const value = await env.NOTES.get(key, "arrayBuffer");
			return value && new Uint8Array(value);
		},
		async put(key, value) {
			counts.kvPut++;
			await env.NOTES.put(key, value);
		},
		async delete(key) {
			counts.kvDelete++;
			await env.NOTES.delete(key);
		},
		async list() {
			return { keys: (await env.NOTES.list()).keys.map(({ name }) => name) };
		},
	};
	const files = bucketFiles(env.FILES);
	const send = files.send;
	files.send = (key, parts) => {
		counts.r2Put++;
		return send(key, parts);
	};
	const stores: Stores = {
		kv: openGate(kv, workerSql, limits),
		files: openFiles(files, workerSql),
	};
	const old: Stores = { ...stores, placeOf: () => "kv" };
	return { stores, old, counts };
}

async function blob(text: string, extension: string) {
	const bytes = new TextEncoder().encode(text);
	return { name: await blobName(bytes, extension), bytes };
}

async function makeNote(slug: string, version = 1): Promise<Note> {
	const figs = [];
	for (let i = 1; i <= 10; i++) {
		figs.push({ file: `${i}.png`, blob: await blob(`${slug} 図${i}`, "png") });
	}
	return { slug, title: `題 ${slug}`, doc: await blob(`${slug} 第${version}版`, "txt"), figs };
}

/** 引っ越しの間の読み方（第13章）。道具の試験で、会員から読めるかを見るために残す。 */
async function readEither(name: string): Promise<Uint8Array | null> {
	const file = await workerFiles().get(fileKey(name));
	if (file) return file;
	const old = await env.NOTES.get(blobKey(name), "arrayBuffer");
	return old && new Uint8Array(old);
}

const text = (bytes: Uint8Array | null) => bytes && new TextDecoder().decode(bytes);
const kvKeys = async () => (await env.NOTES.list()).keys.map(({ name }) => name);
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60 * 1000);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T12:00:00+09:00") });
	for (const key of await kvKeys()) await env.NOTES.delete(key);
	for (const { key } of (await env.FILES.list()).objects) await env.FILES.delete(key);
	await env.DB.batch(
		["quota_usage", "r2_objects", "stripe_events"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("公開1回の書き込みの回数", () => {
	it("全部 KV なら12回。R2 に移すと KV 1回・R2 11回。変えなければ両方0回", async () => {
		const before = open();
		await publish([await makeNote("old")], nothingSent(), before.old);
		expect(before.counts).toMatchObject({ kvPut: 12, r2Put: 0 });

		const { stores, counts } = open();
		const sent = nothingSent();
		await publish([await makeNote("a")], sent, stores);
		expect(counts).toMatchObject({ kvPut: 1, r2Put: 11 });
		await publish([await makeNote("a")], sent, stores);
		expect(counts).toMatchObject({ kvPut: 1, r2Put: 11 });
		await publish([await makeNote("a", 2)], sent, stores);
		expect(counts).toMatchObject({ kvPut: 2, r2Put: 12 });
	});

	it("本文だけ KV に残すと、KV 2回・R2 10回", async () => {
		const { stores, counts } = open();
		stores.placeOf = (name) => (name.endsWith(".txt") ? "kv" : "r2");
		await publish([await makeNote("a")], nothingSent(), stores);
		expect(counts).toMatchObject({ kvPut: 2, r2Put: 10 });
	});
});

describe("引っ越しの間", () => {
	it("引っ越しが終わったので、R2 だけを読む。KV に残っていても見ない", async () => {
		const [a, b, c] = [await blob("R2", "txt"), await blob("KV", "txt"), await blob("ない", "txt")];
		await env.FILES.put(fileKey(a.name), a.bytes);
		await env.NOTES.put(blobKey(b.name), b.bytes);
		expect(text(await readBlob(a.name))).toBe("R2");
		expect(await readBlob(b.name)).toBeNull();
		expect(text(await readEither(b.name))).toBe("KV");
		expect(await readBlob(c.name)).toBeNull();
	});

	it("どの段でも、全部のノートが読める。終わると KV には目次だけが残る", async () => {
		const { stores, old, counts } = open({ write: 900, delete: 10, list: 900 });
		const sent = nothingSent();
		const notes = [await makeNote("a"), await makeNote("b")];
		const readable = async () => {
			for (const { doc, figs } of notes) {
				for (const { name, bytes } of [doc, ...figs.map((fig) => fig.blob)]) {
					expect(text(await readEither(name))).toBe(text(bytes));
				}
			}
		};
		await publish(notes, sent, old); // KV に23個
		await readable();

		// 書き込み先を変えたあとの、新しいノート
		notes.push(await makeNote("c"));
		expect(await publish(notes, sent, stores)).toEqual({ kv: 1, r2: 11, waiting: [] });
		await readable();

		expect(await copyToFiles(sent, stores, 15)).toEqual({ copied: 15, left: 7, broken: [] });
		await readable();
		expect(await copyToFiles(sent, stores, 15)).toEqual({ copied: 7, left: 0, broken: [] });
		expect(await copyToFiles(sent, stores, 15)).toEqual({ copied: 0, left: 0, broken: [] });

		// KV から消すのは1日10個まで。3日かかる
		later(10);
		const left = [];
		for (let day = 0; day < 3; day++) {
			left.push((await drainKv(sent, stores)).left);
			await readable();
			later(24 * 60);
		}
		expect(left).toEqual([12, 2, 0]);
		expect(await kvKeys()).toEqual(["index"]);
		expect(counts.kvDelete).toBe(22);
		expect(await check(sent, stores)).toEqual({ missing: [], unknown: [] });
	});

	it("控えに R2 と書いてあっても、本当にないものは KV から消さない", async () => {
		const { stores, old } = open();
		const sent = nothingSent();
		const note = await makeNote("a");
		await publish([note], sent, old);
		await copyToFiles(sent, stores);
		await env.FILES.delete(fileKey(note.doc.name));
		later(10);
		expect(await drainKv(sent, stores)).toEqual({ deleted: 10, left: 1 });
		expect(text(await readEither(note.doc.name))).toBe("a 第1版");
	});

	it("KV の中身が壊れていたら、写さずに知らせる", async () => {
		const { stores, old } = open();
		const sent = nothingSent();
		const note = await makeNote("a");
		await publish([note], sent, old);
		await env.NOTES.put(blobKey(note.doc.name), "途中で切れた");
		expect(await copyToFiles(sent, stores)).toEqual({
			copied: 10,
			left: 1,
			broken: [note.doc.name],
		});
		expect(await env.FILES.head(fileKey(note.doc.name))).toBeNull();

		// もう一度公開するまでは、check が「あるはずなのにない」と知らせる
		expect((await check(sent, stores)).missing).toEqual([fileKey(note.doc.name)]);
		// 控えから外れたので、公開し直すと手元の原稿から R2 に送られる
		expect(await publish([note], sent, stores)).toEqual({ kv: 0, r2: 1, waiting: [] });
		expect(text(await readBlob(note.doc.name))).toBe("a 第1版");
		later(10);
		expect(await drainKv(sent, stores)).toEqual({ deleted: 10, left: 0 });
		// KV に残った壊れたほうは unknown に出る。手で消す
		expect(await check(sent, stores)).toEqual({ missing: [], unknown: [blobKey(note.doc.name)] });
	});

	it("使われていない古い中身は写さず、先に片づければ KV の残りが0になる", async () => {
		const { stores, old } = open();
		const sent = nothingSent();
		for (const version of [1, 2, 3]) await publish([await makeNote("a", version)], sent, old);
		later(10);
		expect(await sweep(sent, stores)).toEqual({ kv: 2, r2: 0, left: 0 });
		expect(await copyToFiles(sent, stores)).toEqual({ copied: 11, left: 0, broken: [] });
		expect(await drainKv(sent, stores)).toEqual({ deleted: 11, left: 0 });
	});

	it("送る、写す、消すの1つごとに、控えをファイルに残す", async () => {
		const { stores, old } = open();
		const sent = nothingSent();
		const saved: { blobs: number; files: number }[] = [];
		const save = async () => {
			saved.push({ blobs: sent.blobs.length, files: sent.files.length });
		};
		await publish([await makeNote("a")], sent, { ...old, save });
		expect(saved.slice(0, 3).map(({ blobs }) => blobs)).toEqual([1, 2, 3]);
		await copyToFiles(sent, { ...stores, save });
		expect(saved.some(({ files }) => files === 5)).toBe(true);
		later(10);
		await drainKv(sent, { ...stores, save });
		expect(saved.some(({ blobs, files }) => blobs === 5 && files === 11)).toBe(true);
	});

	it("取り下げたノートは、両方から消える", async () => {
		const { stores, old, counts } = open();
		const sent = nothingSent();
		const [a, b] = [await makeNote("a"), await makeNote("b")];
		await publish([a, b], sent, old);
		await copyToFiles(sent, stores);
		await publish([a], sent, stores);
		later(10);
		// R2 からも、控えから外したあとで消す
		const remove = stores.files.delete;
		stores.files.delete = async (key) => {
			expect(sent.files.map(fileKey)).not.toContain(key);
			await remove(key);
		};
		expect(await sweep(sent, stores)).toEqual({ kv: 11, r2: 11, left: 0 });
		expect(counts.kvDelete).toBe(11);
		expect(await readEither(b.doc.name)).toBeNull();
		expect(text(await readEither(a.doc.name))).toBe("a 第1版");
		expect(await check(sent, stores)).toEqual({ missing: [], unknown: [] });
	});
});

describe("D1 の古い記録を月ごとのファイルに移す", () => {
	const seconds = (date: string) => Date.parse(date) / 1000;
	const before = seconds("2026-11-16T00:00:00Z");
	const rows = async () =>
		(await env.DB.prepare("SELECT count(*) AS n FROM stripe_events").first<{ n: number }>())?.n;

	async function addEvents(month: string, count: number) {
		const start = seconds(`${month}-01T00:00:00Z`);
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?1)
			 INSERT INTO stripe_events SELECT 'evt_' || ?2 || '_' || i, 'v1.test', ?3 + i * 60 FROM n`,
		)
			.bind(count, month, start)
			.run();
	}

	it("終わった月だけを、古い順に1か月ずつ移す", async () => {
		await addEvents("2026-09", 3);
		await addEvents("2026-10", 2);
		await addEvents("2026-11", 4);
		const files = workerFiles();
		const step = () => archiveEvents(files, workerSql, before);
		expect(await step()).toEqual({ month: "2026-09", deleted: 3 });
		expect(await step()).toEqual({ month: "2026-10", deleted: 2 });
		expect(await step()).toEqual({ month: null, deleted: 0 });
		expect(await rows()).toBe(4);
		const file = await env.FILES.get(archiveKey("2026-09"));
		expect((await file?.text())?.split("\n")[0]).toBe(
			'{"id":"evt_2026-09_0","type":"v1.test","processed_at":1788220800}',
		);
	});

	it("消すのは1日1,000行まで。続きの日にファイルを作り直さない", async () => {
		await addEvents("2026-09", 2500);
		const files = workerFiles();
		const deleted = [];
		for (let day = 0; day < 3; day++) {
			deleted.push((await archiveEvents(files, workerSql, before)).deleted);
		}
		expect(deleted).toEqual([1000, 1000, 500]);
		const file = await env.FILES.get(archiveKey("2026-09"));
		expect((await file?.text())?.trim().split("\n")).toHaveLength(2500);
	});

	it("R2 に置けなかったら、1行も消さない", async () => {
		await addEvents("2026-09", 3);
		const files = openFiles(bucketFiles(env.FILES), workerSql, 0);
		await expect(archiveEvents(files, workerSql, before)).rejects.toThrow("上限を超えます");
		expect(await rows()).toBe(3);
	});

	it("ファイルに入っていない行は消さない", async () => {
		await addEvents("2026-09", 3);
		const files = workerFiles();
		await env.FILES.put(
			archiveKey("2026-09"),
			'{"id":"evt_2026-09_0","type":"v1.test","processed_at":0}\n',
		);
		expect((await archiveEvents(files, workerSql, before)).deleted).toBe(1);
		expect(await rows()).toBe(2);
	});
});
