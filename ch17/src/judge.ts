import { CAP } from "./tally.ts";
import { type Kind, KINDS, toKind } from "./kinds.ts";

export type Count = { day: string; kind: string; n: number };
export type Row = { kind: Kind; today: number; usual: number; alert: boolean };

/** しきい値の判定はコードが行う。AI には判定させない。 */
export function judge(counts: Count[], today: string, days = 7): Row[] {
	return (Object.keys(KINDS) as Kind[]).map((kind) => {
		const mine = counts.filter((count) => toKind(count.kind) === kind);
		const now = mine.find((count) => count.day === today)?.n ?? 0;
		const past = mine.reduce((sum, count) => sum + (count.day < today ? count.n : 0), 0);
		const usual = Math.round((past / days) * 10) / 10;
		const { floor, ratio } = KINDS[kind];
		// 数は CAP で頭打ちになる。届いた日は、ふだんとの比べ方が当てにならないので必ず知らせる。
		const alert = now >= CAP || (now >= floor && now >= usual * ratio);
		return { kind, today: now, usual, alert };
	});
}
