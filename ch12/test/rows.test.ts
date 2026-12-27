// D1 が読んだ行と書いた行を、試験で見張る。数は手元の D1 が返す meta の値。
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { claim, dayInJapan, openFreely, record } from "../src/drill.ts";
import { historyOf, topicsOf, updateEveryone } from "../src/progress.ts";
import { questions } from "../src/questions.ts";

const DAY = 24 * 60 * 60 * 1000;
const TOPICS = ["数", "暦", "空と地面", "言葉"];
const report: Record<string, string> = {};

const run = async (sql: string, ...values: unknown[]) =>
	(
		await env.DB.prepare(sql)
			.bind(...values)
			.run()
	).meta;

/** 作り物の会員を1人作る。1日20問を days 日分、全部答えたことにする。 */
async function seed(userId: string, days: number): Promise<void> {
	const day = (n: number) => dayInJapan(Date.now() - n * DAY);
	const statements = [
		env.DB.prepare("INSERT INTO users (id, created_at) VALUES (?, 0)").bind(userId),
		...TOPICS.map((topic) =>
			env.DB.prepare("INSERT INTO progress VALUES (?, ?, ?, ?)").bind(
				userId,
				topic,
				days * 5,
				days * 3,
			),
		),
	];
	for (let n = days; n >= 1; n--) {
		statements.push(
			env.DB.prepare(
				`INSERT INTO plays (user_id, day, question_id, correct)
				 SELECT ?, ?, printf('x%03d', value), value % 2 FROM json_each(?)`,
			).bind(userId, day(n), JSON.stringify(Array.from({ length: 20 }, (_, i) => i))),
		);
	}
	await env.DB.batch(statements);
}

/** 前と後の、読んだ行と書いた行を表に残す。 */
function compare(name: string, before: D1Meta, after: D1Meta) {
	report[name] =
		`読む ${before.rows_read} -> ${after.rows_read}、書く ${before.rows_written} -> ${after.rows_written}`;
	console.log(`${name}: ${report[name]}`);
	return { before, after };
}

beforeAll(async () => {
	await seed("user_heavy", 100); // 2,000問を解いた会員
	for (let n = 0; n < 8; n++) await seed(`user_other${n}`, 50); // ほかの会員、合わせて8,000問
});

describe("進み具合の画面", () => {
	it("単元ごとの合計は、記録の全部ではなく4行だけ読む", async () => {
		const { before, after } = compare(
			"単元ごとの合計",
			await run(
				"SELECT question_id, count(correct), sum(correct) FROM plays WHERE user_id = ? GROUP BY question_id",
				"user_heavy",
			),
			await run("SELECT topic, answered, correct FROM progress WHERE user_id = ?", "user_heavy"),
		);
		expect(before.rows_read).toBeGreaterThanOrEqual(2000);
		expect(after.rows_read).toBeLessThanOrEqual(5);
	});

	it("履歴の100ページ目も、1ページ目と同じだけ読む", async () => {
		const pages = [];
		let before: [string, string] | null = null;
		for (let page = 1; page <= 100; page++) {
			const { results, meta }: D1Result<any> = await historyOf("user_heavy", before).all();
			pages.push({ results, meta });
			before = [results.at(-1).day, results.at(-1).id];
		}
		const offset = await env.DB.prepare(
			"SELECT day, question_id AS id, correct FROM plays WHERE user_id = ? ORDER BY day DESC, question_id DESC LIMIT 20 OFFSET 1980",
		)
			.bind("user_heavy")
			.all();
		expect(pages[99]!.results).toEqual(offset.results); // 中身は同じ
		compare("履歴の100ページ目", offset.meta, pages[99]!.meta);
		expect(offset.meta.rows_read).toBeGreaterThanOrEqual(2000);
		expect(pages[99]!.meta.rows_read).toBeLessThanOrEqual(21);
		expect(pages[0]!.meta.rows_read).toBeLessThanOrEqual(21);
	});

	it("全員の合計は、1行だけ読む", async () => {
		await updateEveryone();
		const { before, after } = compare(
			"全員の合計",
			await run("SELECT count(correct), sum(correct) FROM plays"),
			await run("SELECT value FROM settings WHERE name = 'everyone'"),
		);
		expect(before.rows_read).toBeGreaterThanOrEqual(10_000);
		expect(after.rows_read).toBe(1);
	});
});

describe("書く行", () => {
	it("集計を、行ごとの引き金ではなく1つの文で足す", async () => {
		const ids = questions.slice(0, 10).map(({ id }) => id);
		const marks = Object.fromEntries(ids.map((id) => [id, 1]));
		const written = async (statement: () => Promise<unknown>) => {
			const total = "SELECT sum(answered) AS n FROM progress WHERE user_id = 'user_heavy'";
			const before = await env.DB.prepare(total).first<number>("n");
			await statement();
			return (await env.DB.prepare(total).first<number>("n"))! - before!;
		};
		await openFreely("user_heavy", ids);
		expect(await written(() => record("user_heavy", marks))).toBe(10);
		// もう一度送っても、合計は増えない
		expect(await written(() => record("user_heavy", marks))).toBe(0);
	});

	it("同じ値を書き直さない", async () => {
		const upsert = (tail: string) =>
			run(
				`INSERT INTO settings VALUES ('sample', '{"a":1}') ON CONFLICT (name) DO UPDATE SET value = excluded.value ${tail}`,
			);
		await upsert("");
		const { after } = compare(
			"同じ値の上書き",
			await upsert(""),
			await upsert("WHERE value IS NOT excluded.value"),
		);
		expect(after.rows_written).toBe(0);
		expect(await updateEveryone()).toBe(true);
		expect(await updateEveryone()).toBe(false);
	});

	it("100個の設定を、100行ではなく1行の JSON にまとめる", async () => {
		const values = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
		await run("CREATE TABLE sample_rows (name TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID");
		const { before, after } = compare(
			"100個の設定",
			await run(
				"INSERT INTO sample_rows SELECT key, value FROM json_each(?)",
				JSON.stringify(values),
			),
			await run("INSERT INTO settings VALUES ('many', ?)", JSON.stringify(values)),
		);
		expect(before.rows_written).toBe(100);
		expect(after.rows_written).toBe(1);
		await run("DROP TABLE sample_rows");
	});
});

describe("索引", () => {
	it("退会の途中の人を探すのに、利用者の全員を読まない", async () => {
		await run(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)
			 INSERT INTO users (id, created_at) SELECT 'user_bulk' || i, i FROM n`,
		);
		const find =
			"SELECT id FROM users NOT INDEXED WHERE status = 'deleting' ORDER BY created_at LIMIT 3";
		const { before, after } = compare(
			"退会の途中の人を探す",
			await run(find),
			await run(find.replace("NOT INDEXED ", "")),
		);
		expect(before.rows_read).toBeGreaterThanOrEqual(10_000);
		expect(after.rows_read).toBeLessThanOrEqual(1);
	});

	it("1万行ある表に、あとから索引を張ると、1万行ほど書く", async () => {
		const plain = await run("CREATE INDEX sample_plain ON users (created_at)");
		const partial = await run(
			"CREATE INDEX sample_partial ON users (created_at) WHERE status = 'suspended'",
		);
		compare("1万行の表に、あとから索引（全部 -> 停止中の人だけ）", plain, partial);
		expect(plain.rows_written).toBeGreaterThanOrEqual(10_000);
		expect(partial.rows_written).toBeLessThan(10);
		const add = (id: string) => run("INSERT INTO users (id, created_at) VALUES (?, 0)", id);
		const withIndex = await add("user_index1");
		await run("DROP INDEX sample_plain");
		compare("利用者を1人足す（全部の索引あり -> なし）", withIndex, await add("user_index2"));
		await run("DROP INDEX sample_partial");
	});
});

/** 中で送った D1 の文が使った行を、全部足す。 */
async function usage(work: () => Promise<unknown>) {
	const total = { read: 0, written: 0 };
	const original = env.DB.batch.bind(env.DB);
	env.DB.batch = async (statements: D1PreparedStatement[]) => {
		const results = await original<any>(statements);
		for (const { meta } of results) {
			total.read += meta.rows_read;
			total.written += meta.rows_written;
		}
		return results;
	};
	await work();
	env.DB.batch = original;
	return total;
}

describe("合計を数え始める", () => {
	it("はじめて画面を開いたときに1回だけ全部を数え、その後の解答は足していく", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_start', 0)");
		await openFreely("user_start", ["q01", "q02", "q05", "q06"]);
		await record("user_start", { q01: 1, q05: 0 });
		expect(await run("SELECT * FROM progress WHERE user_id = 'user_start'")).toMatchObject({
			rows_read: 0,
		});
		const first = [
			{ topic: "数", answered: 1, correct: 1 },
			{ topic: "暦", answered: 1, correct: 0 },
		];
		expect(await topicsOf("user_start")).toEqual(first);
		await record("user_start", { q01: 1, q02: 1, q06: 1 });
		expect(await topicsOf("user_start")).toEqual([
			{ topic: "数", answered: 2, correct: 2 },
			{ topic: "暦", answered: 2, correct: 1 },
		]);
	});

	it("記録に失敗したときは、合計も増えない。やり直すと、1回分だけ増える", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_half', 0)");
		await run("INSERT INTO progress VALUES ('user_half', '数', 0, 0)");
		await openFreely("user_half", ["q01"]);
		// 解答を書く文だけを失敗させる。
		await run(`CREATE TRIGGER broken BEFORE UPDATE OF correct ON plays
			BEGIN SELECT RAISE(ABORT, 'broken'); END`);
		await expect(record("user_half", { q01: 1 })).rejects.toThrow("broken");
		await run("DROP TRIGGER broken");
		expect(await topicsOf("user_half")).toEqual([{ topic: "数", answered: 0, correct: 0 }]);
		await record("user_half", { q01: 1 });
		expect(await topicsOf("user_half")).toEqual([{ topic: "数", answered: 1, correct: 1 }]);
	});
});

describe("解く人が1日に使う行", () => {
	it("無料会員が10問を開いて答える", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_free', 0)");
		const ids = questions.slice(0, 10).map(({ id }) => id);
		const marks = Object.fromEntries(ids.map((id) => [id, 1]));
		const opened = await usage(() => claim("user_free", ids));
		const graded = await usage(() => record("user_free", marks));
		console.log("10問を開く", opened, "採点する", graded);
		// 進み具合の画面を使わない人には、合計の行を書かない
		expect(opened.written + graded.written).toBe(20);
	});

	it("有料会員が200問を解いても、10問ごとの行数は最初と最後で同じ", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_200', 0)");
		await run("INSERT INTO progress VALUES ('user_200', 'その他', 0, 0)");
		const ids = Array.from({ length: 200 }, (_, i) => `y${String(i).padStart(3, "0")}`);
		const steps: { read: number; written: number }[] = [];
		for (let i = 0; i < 200; i += 10) {
			const some = ids.slice(i, i + 10);
			steps.push(
				await usage(async () => {
					await openFreely("user_200", some);
					await record("user_200", Object.fromEntries(some.map((id) => [id, 1])));
				}),
			);
		}
		const sum = (key: "read" | "written") => steps.reduce((n, step) => n + step[key], 0);
		console.log("最初の10問", steps[0], "最後の10問", steps.at(-1));
		console.log(`200問: 読む ${sum("read")}、書く ${sum("written")}`);
		expect(steps.at(-1)!.read).toBeLessThanOrEqual(steps[0]!.read + 5);

		// 上の200問は1つの単元。10問が4つの単元に散らばると、合計の行を3つ多く書く。
		await run("INSERT INTO users (id, created_at) VALUES ('user_spread', 0)");
		await run("INSERT INTO progress VALUES ('user_spread', 'その他', 0, 0)");
		const mixed = questions.slice(2, 12).map(({ id }) => id);
		const spread = await usage(async () => {
			await openFreely("user_spread", mixed);
			await record("user_spread", Object.fromEntries(mixed.map((id) => [id, 1])));
		});
		console.log("4つの単元に散らばった10問", spread);
		expect(spread.written).toBe(steps[0]!.written + 3);
	});

	it("【比較】集計を引き金（トリガー）でやると、答えるたびに1行ずつ多く書く", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_trigger', 0)");
		await run(`CREATE TRIGGER sample_count AFTER UPDATE OF correct ON plays
			WHEN OLD.correct IS NULL AND NEW.correct IS NOT NULL BEGIN
			INSERT INTO progress VALUES (NEW.user_id, 'trigger', 1, NEW.correct)
			ON CONFLICT (user_id, topic) DO UPDATE SET answered = answered + 1, correct = correct + excluded.correct;
			END`);
		await openFreely("user_trigger", ["q01", "q02", "q03", "q04", "q05"]);
		const meta = await run("UPDATE plays SET correct = 1 WHERE user_id = 'user_trigger'");
		await run("DROP TRIGGER sample_count");
		console.log(`引き金: 5問の採点で書く ${meta.rows_written}`);
		expect(meta.rows_written).toBe(10);
	});

	it("【比較】1日分を1行の JSON にすると、書く行は10分の1になる", async () => {
		await run(
			"CREATE TABLE sample_days (user_id TEXT, day TEXT, marks TEXT, PRIMARY KEY (user_id, day)) WITHOUT ROWID",
		);
		const opened = await run("INSERT INTO sample_days VALUES ('u', '2026-12-26', ?)", "{}");
		const graded = await run(
			"UPDATE sample_days SET marks = ? WHERE user_id = 'u' AND day = '2026-12-26'",
			JSON.stringify(Object.fromEntries(questions.slice(0, 10).map(({ id }) => [id, 1]))),
		);
		await run("DROP TABLE sample_days");
		expect(opened.rows_written + graded.rows_written).toBe(2);
	});

	it("1問の記録が、保存の場所をどれだけ使うか", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_size', 0)");
		const before = await run("SELECT 1");
		await seed("user_01KDEMO0000000000000000000", 390);
		const after = await run("SELECT 1");
		const bytes = (after.size_after - before.size_after) / 7800;
		console.log(`1問の記録: 約${Math.round(bytes)}バイト、500MB で約${Math.floor(5e8 / bytes)}問`);
		expect(bytes).toBeLessThan(200);
	});

	it("400日より古い自分の記録は、次に開いたときに消える。合計と他人の分は残る", async () => {
		const old = dayInJapan(Date.now() - 401 * DAY);
		await run("INSERT INTO plays VALUES ('user_free', ?, 'q01', 1)", old);
		await run("INSERT INTO plays VALUES ('user_heavy', ?, 'q01', 1)", old);
		expect((await topicsOf("user_free")).reduce((n, row) => n + row.answered, 0)).toBe(11);
		await claim("user_free", ["q01"]);
		const { results } = await env.DB.prepare("SELECT user_id FROM plays WHERE day = ?")
			.bind(old)
			.all();
		expect(results).toEqual([{ user_id: "user_heavy" }]);
		const total = await env.DB.prepare(
			"SELECT sum(answered) AS n FROM progress WHERE user_id = 'user_free'",
		).first<number>("n");
		expect(total).toBe(11);
	});

	it("古い記録がたまっていても、1回に消すのは20行まで。残りは次の回に消える", async () => {
		await run("INSERT INTO users (id, created_at) VALUES ('user_backlog', 0)");
		const add = `INSERT INTO plays (user_id, day, question_id, correct)
			SELECT 'user_backlog', ?1, printf('x%03d', value), 1 FROM json_each(?2)`;
		for (const n of [402, 401]) {
			const day = dayInJapan(Date.now() - n * DAY);
			await run(add, day, JSON.stringify(Array.from({ length: 15 }, (_, i) => i)));
		}
		const today = dayInJapan();
		const old = async () => {
			const sql = "SELECT count(*) AS n FROM plays WHERE user_id = 'user_backlog' AND day < ?";
			return env.DB.prepare(sql).bind(today).first<number>("n");
		};
		const first = await usage(() => claim("user_backlog", ["q01"]));
		console.log("古い30行がある人が1問開く", first);
		expect(first.written).toBe(21);
		expect(await old()).toBe(10);
		await claim("user_backlog", ["q02"]);
		expect(await old()).toBe(0);
	});

	it("記録を消すのも、書く行に数える", async () => {
		await seed("user_delete", 1);
		const meta = await run("DELETE FROM plays WHERE user_id = 'user_delete'");
		console.log(`20行を消す: 書く ${meta.rows_written}`);
		expect(meta.rows_written).toBe(20);
	});
});
