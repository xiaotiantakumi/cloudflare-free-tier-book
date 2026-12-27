import { expect, test } from "vite-plus/test";
import { table } from "../tools/meter.ts";

test("自分の数と、書き写した数を並べる", () => {
	const lines = table(
		[
			["answer", 30_000],
			["signup", 25_000],
		],
		["requests=31000", "typo=1"],
	);
	expect(lines[0]).toBe("rows_written: 55000 / 100000（55%） ← 5割超え");
	expect(lines[1]).toBe("requests: 31000 / 100000（31%）");
	expect(lines).toHaveLength(4);
});
