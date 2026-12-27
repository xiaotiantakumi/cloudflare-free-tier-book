/** 自分の PC が「待ち」を取りに行く（H1）。npm run night [-- --remote] */
import { mkdir, writeFile } from "node:fs/promises";
import { type Exec, realExec, sql, type Target } from "./cf.ts";

const DATABASE = process.env.D1_ID ?? "00000000-0000-4000-8000-000000000015";
/** 取ったまま30分たった仕事は、PC が落ちたとみなして取り直す。3回落ちたら諦める。
 *  動いているかどうかは分からないので、いちばん長くかかる仕事より長くする。 */
const STALE = 30 * 60;
const TRIES = 3;

const CLAIM = `UPDATE jobs SET status = 'taken', claimed_at = CAST(?1 AS INTEGER), tries = tries + 1
 WHERE id = (SELECT id FROM jobs
   WHERE status IN ('waiting', 'taken')
     AND (status = 'waiting' OR claimed_at < CAST(?2 AS INTEGER))
     AND tries < CAST(?3 AS INTEGER)
   ORDER BY id LIMIT 1)
 RETURNING id, kind, input`;

/** 3回取っても終わらなかった仕事は、失敗にする。taken のままだと、retry でも待ちに戻せない。 */
const GIVE_UP = `UPDATE jobs SET status = 'failed'
 WHERE status IN ('waiting', 'taken') AND status = 'taken'
   AND claimed_at < CAST(?1 AS INTEGER) AND tries >= CAST(?2 AS INTEGER)
 RETURNING id`;

/** 自分が取った分だけを終わらせる。取り直されていたら0行で、結果は書かない。 */
const FINISH = `UPDATE jobs SET status = ?1
 WHERE id = ?2 AND status = 'taken' AND claimed_at = CAST(?3 AS INTEGER)
 RETURNING id`;

/** 仕事の種類ごとの中身。Worker の10ミリ秒を気にせず書ける。 */
export const KINDS: Record<string, (input: string) => string> = {
	// 本文から、2文字ずつの索引を作る。静的ファイルで配ってよいのは、公開しているページの分だけ。
	"search-index": (input) => {
		const text = input.replaceAll(/\s+/g, "");
		const grams = new Set<string>();
		for (let i = 0; i + 1 < text.length; i++) grams.add(text.slice(i, i + 2));
		return JSON.stringify([...grams].sort());
	},
};

export async function work(remote: boolean, exec: Exec = realExec, out = "out") {
	const target: Target = { database: DATABASE, remote, write: true };
	const report = { done: 0, failed: 0 };
	const stale = Math.floor(Date.now() / 1000) - STALE;
	for (const [id] of await sql(target, GIVE_UP, [`${stale}`, `${TRIES}`], exec)) {
		console.error(`仕事 ${id} は、${TRIES}回とも途中で止まったので失敗にしました`);
		report.failed++;
	}
	for (;;) {
		const now = Math.floor(Date.now() / 1000);
		const [row] = await sql(target, CLAIM, [`${now}`, `${now - STALE}`, `${TRIES}`], exec);
		if (!row) return report;
		const [id, kind, input] = row as [number, string, string];
		let status: "done" | "failed" = "done";
		try {
			const task = KINDS[kind];
			if (!task) throw new Error("unknown_kind");
			await mkdir(out, { recursive: true });
			await writeFile(`${out}/${id}.json`, task(input));
		} catch (error) {
			console.error(`仕事 ${id} が失敗: ${error instanceof Error ? error.message : "unknown"}`);
			status = "failed";
		}
		const [kept] = await sql(target, FINISH, [status, `${id}`, `${now}`], exec);
		if (kept) report[status]++;
		else console.error(`仕事 ${id} は、終わる前に取り直されていたので、結果を書きませんでした`);
	}
}

if (import.meta.main) console.log(await work(process.argv.includes("--remote")));
