import { env as worker } from "cloudflare:workers";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { Exec } from "../tools/cf.ts";
import { work } from "../tools/night.ts";
import { run } from "../tools/ops.ts";

const calls: { args: string[]; token: string | undefined }[] = [];
const exec: Exec = async (args, env) => {
	calls.push({ args, token: env.CLOUDFLARE_API_TOKEN });
	return JSON.stringify([{ success: true, results: { rows: [] } }]);
};

afterEach(() => {
	calls.length = 0;
	vi.unstubAllEnvs();
});

test("何も付けなければ手元に向き、鍵を渡さない", async () => {
	vi.stubEnv("CLOUDFLARE_API_TOKEN", "leftover");
	await run(["stats"], exec);
	expect(calls[0]?.args).toContain("--local");
	expect(calls[0]?.token).toBeUndefined();
});

test("公開先を読むときは、読むだけの鍵を使う", async () => {
	vi.stubEnv("CF_READ_TOKEN", "read");
	vi.stubEnv("CF_WRITE_TOKEN", "write");
	await run(["stats", "--remote"], exec);
	expect(calls[0]?.token).toBe("read");
	expect(calls[0]?.args).not.toContain("--local");
});

test("公開先の書き換えは、--yes がないと動かない", async () => {
	vi.stubEnv("CF_WRITE_TOKEN", "write");
	await expect(run(["retry", "1", "--remote"], exec)).rejects.toThrow("--yes");
	expect(calls).toHaveLength(0);
	await run(["retry", "1", "--remote", "--yes"], exec);
	expect(calls[0]?.token).toBe("write");
});

test("値は SQL の文に埋め込まない", async () => {
	await run(["enqueue", "search-index", "'); DROP TABLE jobs; --a"], exec);
	const args = calls[0]?.args ?? [];
	expect(args[args.indexOf("--sql") + 1]).not.toContain("DROP");
});

/** cf の代わりに、試験の D1 で同じ文を動かす。値は、本物と同じく文字列で渡す。 */
const onTestD1: Exec = async (args) => {
	const values = args.filter((_, i) => args[i - 1] === "--params");
	const rows = await worker.DB.prepare(args[args.indexOf("--sql") + 1])
		.bind(...values)
		.raw();
	return JSON.stringify([{ success: true, results: { rows } }]);
};

test("3回とも途中で止まった仕事は失敗になり、retry で待ちに戻せる", async () => {
	await worker.DB.prepare(
		"INSERT INTO jobs (id, kind, input, status, claimed_at, tries) VALUES (6, 'search-index', 'a', 'taken', 1, 3)",
	).run();
	vi.spyOn(console, "error").mockImplementation(() => {});
	expect(await work(false, onTestD1)).toEqual({ done: 0, failed: 1 });
	expect(await run(["stats"], onTestD1)).toEqual([["failed", 1]]);
	expect(await run(["retry", "6"], onTestD1)).toEqual([[6]]);
	expect(await run(["stats"], onTestD1)).toEqual([["waiting", 1]]);
	vi.restoreAllMocks();
});

test("終わる前に取り直された仕事の結果は、先に取った側からは書かない", async () => {
	await worker.DB.batch([
		worker.DB.prepare("DELETE FROM jobs"),
		worker.DB.prepare("INSERT INTO jobs (id, kind, input) VALUES (7, 'search-index', 'ab')"),
	]);
	vi.spyOn(console, "error").mockImplementation(() => {});
	// 結果を書く直前に、ほかの PC が取り直したことにする。
	const retaken: Exec = async (args, env) => {
		if (args[args.indexOf("--sql") + 1]?.includes("SET status = ?1\n")) {
			await worker.DB.prepare(
				"UPDATE jobs SET claimed_at = claimed_at + 1, tries = tries + 1 WHERE id = 7",
			).run();
		}
		return onTestD1(args, env);
	};
	expect(await work(false, retaken)).toEqual({ done: 0, failed: 0 });
	expect(await run(["stats"], onTestD1)).toEqual([["taken", 1]]);
	vi.restoreAllMocks();
});

test("終わった仕事が1万件たまっても、待ちを見に行くときに読むのは数行", async () => {
	await worker.DB.batch([
		worker.DB.prepare("DELETE FROM jobs"),
		worker.DB.prepare(
			`INSERT INTO jobs (kind, input, status)
			 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)
			 SELECT 'search-index', '', 'done' FROM n`,
		),
	]);
	let rowsRead = 0;
	const counted: Exec = async (args) => {
		const values = args.filter((_, i) => args[i - 1] === "--params");
		const { results, meta } = await worker.DB.prepare(args[args.indexOf("--sql") + 1])
			.bind(...values)
			.all();
		rowsRead += meta.rows_read;
		return JSON.stringify([{ success: true, results: { rows: results } }]);
	};
	expect(await work(false, counted)).toEqual({ done: 0, failed: 0 });
	expect(rowsRead).toBeLessThan(10);
});
