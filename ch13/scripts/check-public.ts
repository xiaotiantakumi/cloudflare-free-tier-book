// 公開の前に、public/ の中を見る。ファイルの数と大きさの決まりと、会員向けの混入を確かめる。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_FILES = 20_000;
const MAX_BYTES = 25 * 1024 * 1024;

const filesIn = (root: string) =>
	readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const files = filesIn("public");
const members = new Set(filesIn("notes/pages").map(hash));
const problems = [
	...(files.length > MAX_FILES ? [`ファイルが${files.length}個あります（2万個まで）`] : []),
	...files.filter((f) => statSync(f).size > MAX_BYTES).map((f) => `25MiB を超えています: ${f}`),
	...files.filter((f) => members.has(hash(f))).map((f) => `会員向けのファイルです: ${f}`),
];
if (problems.length > 0) throw new Error(problems.join("\n"));

const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
console.log(`public/: ${files.length}ファイル、${(total / 1000).toFixed(0)}KB`);
