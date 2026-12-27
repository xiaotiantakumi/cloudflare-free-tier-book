// 第4章の plays の表を手元の SQLite に作り、1行が何バイトになるかを測る。D1 の上の値ではない。
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = mkdtempSync(join(tmpdir(), "plays-"));
const file = join(directory, "plays.db");
const db = new DatabaseSync(file);
db.exec(`CREATE TABLE plays (
  user_id TEXT NOT NULL, day TEXT NOT NULL, question_id TEXT NOT NULL,
  correct INTEGER CHECK (correct IN (0, 1)),
  PRIMARY KEY (user_id, day, question_id)
) STRICT, WITHOUT ROWID`);
const empty = statSync(file).size;
const insert = db.prepare("INSERT INTO plays VALUES (?, ?, ?, 1)");

// 利用者の ID は、認証基盤の ID に近い長さ（31文字）の架空の値にする。
const users = Array.from({ length: 5000 }, (_, n) => `user_${String(n * 7919).padStart(26, "0")}`);
let rows = 0;
db.exec("BEGIN");
for (let day = 1; day <= 20; day++) {
	const date = `2027-01-${String(day).padStart(2, "0")}`;
	for (const user of users) {
		for (let q = 1; q <= 10; q++) {
			insert.run(user, date, `q${String(q).padStart(2, "0")}`);
			rows++;
		}
	}
}
db.exec("COMMIT");
db.close();
console.log(`${rows.toLocaleString("en-US")}行、1行あたり ${((statSync(file).size - empty) / rows).toFixed(1)}バイト`);
rmSync(directory, { recursive: true });
