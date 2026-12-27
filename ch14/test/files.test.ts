/// <reference types="vite-plus/client" />
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openFiles, StorageFull } from "../src/files/guard.ts";
import { type Bucket, bucketFiles, fileUsage, workerSql } from "../src/files/worker.ts";
import { usedToday } from "../src/quota.ts";

const MB = 1024 * 1024;
const item = (key: string, ...sizes: number[]) => ({
	key,
	parts: sizes.map((size) => new Uint8Array(size)),
});
const setCap = (cap: number) => env.DB.prepare("UPDATE r2_total SET cap = ?").bind(cap).run();
const stored = async () => (await fileUsage()).bytes;

/** R2 に本当に届いた、書き込みに数えられる操作を記録する。 */
function watched() {
	const calls: string[] = [];
	const r2 = env.FILES;
	const bucket: Bucket = {
		get: (key) => r2.get(key),
		delete: (key) => r2.delete(key),
		put(key, value) {
			calls.push("put");
			return r2.put(key, value);
		},
		list(options) {
			calls.push("list");
			return r2.list(options);
		},
		async createMultipartUpload(key) {
			calls.push("create");
			const upload = await r2.createMultipartUpload(key);
			return {
				uploadPart(number, value) {
					calls.push("part");
					return upload.uploadPart(number, value);
				},
				complete(parts) {
					calls.push("complete");
					return upload.complete(parts);
				},
				abort: () => upload.abort(),
			};
		},
	};
	return { calls, files: bucketFiles(bucket) };
}

beforeEach(async () => {
	for (const { key } of (await env.FILES.list()).objects) await env.FILES.delete(key);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM quota_usage"),
		env.DB.prepare("DELETE FROM r2_objects"),
	]);
	await setCap(9_000_000_000);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("保存の上限", () => {
	it("合計が上限ちょうどまでは置けて、1バイトでも超えると断る", async () => {
		await setCap(1000);
		const { files, calls } = watched();
		const gate = openFiles(files, workerSql);
		await gate.putAll([item("a", 600)]);
		await gate.putAll([item("b", 400)]);
		await expect(gate.putAll([item("c", 1)])).rejects.toThrow(StorageFull);
		expect(calls).toEqual(["put", "put"]);
		expect(await stored()).toBe(1000);
		expect(await env.FILES.head("c")).toBeNull();
	});

	it("まとめて置くとき、1つでも入らなければ、どれも置かない", async () => {
		await setCap(1000);
		const { files, calls } = watched();
		const gate = openFiles(files, workerSql);
		await expect(gate.putAll([item("a", 600), item("b", 600)])).rejects.toThrow(StorageFull);
		expect(calls).toEqual([]);
		expect(await stored()).toBe(0);
	});

	it("10個が同時に来ても、合計は上限を超えない", async () => {
		await setCap(1000);
		const { files, calls } = watched();
		const gate = openFiles(files, workerSql);
		await Promise.allSettled(
			Array.from({ length: 10 }, (_, i) => gate.putAll([item(`k${i}`, 300)])),
		);
		expect(calls).toHaveLength(3);
		expect(await stored()).toBe(900);
	});

	it("上書きは差だけを足し、消すと空く", async () => {
		await setCap(1000);
		const gate = openFiles(watched().files, workerSql);
		await gate.putAll([item("a", 600)]);
		await gate.putAll([item("a", 900)]);
		expect(await stored()).toBe(900);
		// 小さいもので上書きしても、台帳は大きいほうのまま
		await gate.putAll([item("a", 100)]);
		expect(await stored()).toBe(900);
		await gate.delete("a");
		expect(await stored()).toBe(0);
		await gate.putAll([item("b", 1000)]);
	});

	it("置くのに失敗しても、台帳は多めのまま残る", async () => {
		const { files } = watched();
		files.send = () => Promise.reject(new Error("通信が切れた"));
		const gate = openFiles(files, workerSql);
		await expect(gate.putAll([item("a", 600)])).rejects.toThrow("通信が切れた");
		expect(await stored()).toBe(600);
	});
});

describe("書き込みの回数の上限", () => {
	it("1つずつ、一覧の1ページずつ、分けて送る1つずつを数える", async () => {
		const { files, calls } = watched();
		const gate = openFiles(files, workerSql);
		await gate.putAll([item("a", 10), item("b", 10)]); // 2回
		await gate.putAll([item("big", 5 * MB, 5 * MB, 10)]); // 3つに分けて5回
		expect(await gate.list()).toEqual(["a", "b", "big"]); // 1回
		await gate.get("a");
		await gate.delete("a");
		expect(calls.join(" ")).toBe("put put create part part part complete list");
		expect(await usedToday(workerSql, "r2_write")).toBe(calls.length);
		expect((await env.FILES.head("big"))?.size).toBe(10 * MB + 10);
	});

	it("上限に届いたら R2 に1回も送らず、朝9時に戻る", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:59:00+09:00") });
		const { files, calls } = watched();
		const gate = openFiles(files, workerSql, 6);
		await gate.putAll([item("a", 1), item("b", 1), item("c", 1)]);
		await expect(gate.putAll([item("big", 5 * MB, 1)])).rejects.toThrow("上限を超えます");
		expect(calls).toHaveLength(3);
		await gate.putAll([item("d", 1), item("e", 1), item("f", 1)]);
		await expect(gate.list()).rejects.toThrow("上限を超えます");
		vi.setSystemTime(new Date("2026-12-26T09:00:00+09:00"));
		expect(await gate.list()).toHaveLength(6);
	});

	it("D1 が使えないときは、書かない側に倒れる", async () => {
		const { files, calls } = watched();
		const down = () => Promise.reject(new Error("D1 が止まっている"));
		await expect(openFiles(files, down).putAll([item("a", 1)])).rejects.toThrow("D1");
		expect(calls).toEqual([]);
	});
});

it("env.FILES を使うファイルは、数える入口と、読むだけの serve.ts だけ", () => {
	const sources = import.meta.glob<string>("../src/**/*.ts", {
		query: "?raw",
		import: "default",
		eager: true,
	});
	// 書き方ではなく、FILES という語で探す。別の名前に入れてから書く形も見つかる。
	const users = Object.entries(sources)
		.filter(([, text]) => /\bFILES\b/.test(text))
		.map(([path]) => path);
	expect(Object.keys(sources).length).toBeGreaterThan(10);
	expect(users).toEqual(["../src/files/serve.ts", "../src/files/worker.ts"]);
	for (const path of users) {
		// 入口のファイルの中でも、数える形に包まずに書かない。
		expect(sources[path]).not.toMatch(
			/FILES\s*\.\s*(put|list|delete|createMultipartUpload|resumeMultipartUpload)\b/,
		);
	}
});
