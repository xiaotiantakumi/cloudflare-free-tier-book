import { mkdir, writeFile } from "node:fs/promises";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { workerSql } from "../src/files/worker.ts";
import { fileKey, INDEX_KEY } from "../src/notes/format.ts";
import { usedToday } from "../src/quota.ts";
import { readNotes } from "../scripts/lib/folder.ts";
import { indexComesFirst } from "../scripts/lib/mp4.ts";
import { Browser } from "./helpers.ts";

const NAME = `${"a".repeat(32)}.mp4`;
const PATH = `/api/figures/${NAME}`;
const SIZE = 3000;
const movie = new Uint8Array(SIZE).map((_, i) => i % 251);

const setAccess = (until: number) =>
	env.DB.prepare(
		`INSERT INTO subscriptions (id, user_id, status, access_until, synced_at)
		 VALUES ('sub_m', 'user_A', 'active', ?, 0)
		 ON CONFLICT (id) DO UPDATE SET access_until = excluded.access_until`,
	)
		.bind(until)
		.run();

async function paidMember(): Promise<Browser> {
	const browser = new Browser();
	await browser.login();
	await setAccess(9_999_999_999);
	return browser;
}

const range = (browser: Browser, value: string) =>
	browser.request(PATH, { headers: { Range: value } });

/** R2 を読んだ回数と、一覧を取った回数。 */
function watchFiles() {
	const get = vi.spyOn(env.FILES, "get");
	const head = vi.spyOn(env.FILES, "head");
	const list = vi.spyOn(env.FILES, "list");
	return {
		reads: () => get.mock.calls.length + head.mock.calls.length,
		lists: () => list.mock.calls.length,
	};
}

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM subscriptions").run();
	await env.FILES.put(fileKey(NAME), movie);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("動画を、頼まれた部分だけ返す", () => {
	it("頼み方がなければ全部。途中から頼めることも伝える", async () => {
		const response = await (await paidMember()).request(PATH);
		expect(response.status).toBe(200);
		expect(response.headers.get("Accept-Ranges")).toBe("bytes");
		expect(response.headers.get("Content-Type")).toBe("video/mp4");
		expect(response.headers.get("Cache-Control")).toContain("private");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(movie);
	});

	it.each([
		["bytes=0-1", 0, 1],
		["bytes=0-", 0, 2999],
		["bytes=1000-1999", 1000, 1999],
		["bytes=2500-", 2500, 2999],
		["bytes=-100", 2900, 2999],
		["bytes=2990-9999", 2990, 2999],
	])("%s には、その部分だけを 206 で返す", async (value, first, last) => {
		const response = await range(await paidMember(), value);
		expect(response.status).toBe(206);
		expect(response.headers.get("Content-Range")).toBe(`bytes ${first}-${last}/${SIZE}`);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(movie.slice(first, last + 1));
	});

	it.each(["bytes=3000-", "bytes=5000-5999", "bytes=-0"])(
		"ファイルの外（%s）を頼まれたら 416 で、大きさを教える",
		async (value) => {
			const response = await range(await paidMember(), value);
			expect(response.status).toBe(416);
			expect(response.headers.get("Content-Range")).toBe(`bytes */${SIZE}`);
		},
	);

	it("R2 が別の理由で失敗したら、416 とは言わない", async () => {
		const browser = await paidMember();
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(env.FILES, "get").mockRejectedValue(new Error("get: 不調 (10001)"));
		expect((await range(browser, "bytes=0-999")).status).toBe(503);
	});

	it.each(["bytes=5-2", "bytes=a-b", "lines=0-1", "bytes=0-1,5-6"])(
		"読めない頼み方 %s には、全部を返す",
		async (value) => {
			const response = await range(await paidMember(), value);
			expect(response.status).toBe(200);
			expect((await response.arrayBuffer()).byteLength).toBe(SIZE);
		},
	);
});

describe("権利", () => {
	it("未ログインと無料会員には渡さず、R2 も読まない", async () => {
		const files = watchFiles();
		const free = new Browser();
		await free.login();
		expect((await range(new Browser(), "bytes=0-1")).status).toBe(401);
		expect((await range(free, "bytes=0-1")).status).toBe(403);
		expect(files.reads()).toBe(0);
	});

	it("見ている途中で期限が切れたら、次の部分からは渡さない", async () => {
		const browser = await paidMember();
		expect((await range(browser, "bytes=0-999")).status).toBe(206);
		await setAccess(1);
		expect((await range(browser, "bytes=1000-1999")).status).toBe(403);
	});
});

describe("1回の呼び出しで R2 を読む回数", () => {
	it("どの入口も3回までで、一覧は取らない", async () => {
		const doc = `${"b".repeat(32)}.txt`;
		await env.FILES.put(fileKey(doc), "本文");
		const index = { m: { title: "題", doc, figs: { "01.mp4": NAME } } };
		await env.NOTES.put(INDEX_KEY, JSON.stringify(index));
		const browser = await paidMember();
		const files = watchFiles();
		const counted: Record<string, number> = {};
		const count = async (label: string, path: string, headers = {}) => {
			const before = files.reads();
			const response = await browser.request(path, { headers });
			await response.arrayBuffer();
			counted[`${label} ${response.status}`] = files.reads() - before;
		};
		await count("ノートの一覧", "/api/notes");
		await count("本文", "/api/notes/m");
		await count("動画の途中", PATH, { Range: "bytes=1000-1999" });
		await count("ファイルの外", PATH, { Range: "bytes=3000-" });
		await count("ない名前", `/api/figures/${"c".repeat(32)}.mp4`);
		await count("もう持っている", PATH, { "If-None-Match": `"${NAME}"` });
		expect(counted).toEqual({
			"ノートの一覧 200": 0,
			"本文 200": 1,
			"動画の途中 206": 1,
			"ファイルの外 416": 2,
			"ない名前 404": 1,
			"もう持っている 304": 0,
		});
		expect(files.lists()).toBe(0);
		// 読むだけなら、書き込みの枠は1回も使わない
		expect(await usedToday(workerSql, "r2_write")).toBe(0);
	});
});

describe("動画の目次の位置", () => {
	/** 大きさ（4バイト）と名前（4バイト）と、中身。 */
	function box(name: string, body = 8): number[] {
		const size = [0, 0, 0, 8 + body];
		return [...size, ...new TextEncoder().encode(name), ...Array.from({ length: body }, () => 0)];
	}
	const check = (...boxes: number[][]) => indexComesFirst(new Uint8Array(boxes.flat()));

	it("先頭にあれば通し、末尾にあるもの、動画でないものは断る", () => {
		expect(check(box("ftyp"), box("moov"), box("mdat"))).toBe(true);
		expect(check(box("ftyp"), box("free"), box("mdat"), box("moov"))).toBe(false);
		expect(check(box("ftyp"))).toBe(false);
		expect(indexComesFirst(new Uint8Array(100))).toBe(false);
	});

	it("公開のコマンドも、目次が末尾の動画があると止まる", async () => {
		const folder = "/tmp/pages/a";
		await mkdir(folder, { recursive: true });
		await writeFile(`${folder}/note.txt`, "題");
		await writeFile(
			`${folder}/01.mp4`,
			new Uint8Array([box("ftyp"), box("moov"), box("mdat")].flat()),
		);
		expect(await readNotes("/tmp/pages")).toHaveLength(1);
		await writeFile(
			`${folder}/02.mp4`,
			new Uint8Array([box("ftyp"), box("mdat"), box("moov")].flat()),
		);
		await expect(readNotes("/tmp/pages")).rejects.toThrow("目次が先頭にありません: 02.mp4");
	});
});
