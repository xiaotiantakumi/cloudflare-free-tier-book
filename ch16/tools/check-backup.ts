/** 書き出した SQL が読み戻せるかを、手元の空の SQLite で確かめる。node tools/check-backup.ts backup.sql */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function restore(dump: string): Record<string, number> {
	const db = new DatabaseSync(":memory:");
	db.exec(dump);
	const tables = db
		.prepare(
			"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
		)
		.all() as { name: string }[];
	return Object.fromEntries(
		tables.map(({ name }) => {
			const row = db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number };
			return [name, row.n];
		}),
	);
}

if (import.meta.main) console.log(restore(readFileSync(process.argv[2] ?? "backup.sql", "utf8")));
