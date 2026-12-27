// 誰に見せてもよい一覧を、公開の前にファイルにしておく。答えと問題文は入れない。
import { writeFileSync } from "node:fs";
import { questions } from "../src/questions.ts";

const units = questions.map(({ id, topic }) => ({ id, topic }));
writeFileSync("public/units.json", `${JSON.stringify(units, null, "\t")}\n`);
console.log(`units.json: ${units.length}問`);
