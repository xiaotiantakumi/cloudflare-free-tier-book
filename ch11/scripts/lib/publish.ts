import { blobKey, INDEX_KEY, type NotesIndex, NOTICE_KEY } from "../../src/notes/format.ts";
import type { Gate, Item } from "./gate.ts";

/** 手元のフォルダから読んだノート1つ。名前は中身から作ってある。 */
export type Blob = { name: string; bytes: Uint8Array };
export type Note = { slug: string; title: string; doc: Blob; figs: { file: string; blob: Blob }[] };

/** 前回までに送ったものの控え。手元のファイルに残す。 */
export type Sent = { index: NotesIndex; blobs: string[]; indexAt: number };
export const nothingSent = (): Sent => ({ index: {}, blobs: [], indexAt: 0 });

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** 控えをファイルに残す処理。1つ送る（消す）たびに呼ぶので、途中で止めても続きから進む。 */
export type Save = () => Promise<void>;
const noSave: Save = async () => {};

/**
 * 置いてある目次を読み、控えと違えば控えを合わせる。違っていたかを返す。
 * 目次を書いた直後に止まると、控えだけが古くなる。そのまま片づけると、公開中の中身を消してしまう。
 */
async function readIndex(sent: Sent, gate: Gate, save: Save): Promise<boolean> {
	const live = await gate.get(INDEX_KEY);
	const text = live && new TextDecoder().decode(live);
	if (!text || text === JSON.stringify(sent.index)) return false;
	sent.index = JSON.parse(text) as NotesIndex;
	sent.indexAt = Date.now();
	await save();
	return true;
}

/** フォルダの中身と置いてある中身をそろえる。送るのは、控えにないものだけ。 */
export async function publish(notes: Note[], sent: Sent, gate: Gate, save = noSave) {
	const differed = await readIndex(sent, gate, save);
	const known = new Set(sent.blobs);
	const next: NotesIndex = {};
	const queue: Item[] = [];
	const waiting: string[] = [];
	// 最後に目次を書く1回分を、先に取っておく。
	let room = (await gate.writesLeft()) - 1;

	for (const { slug, title, doc, figs } of notes) {
		// まだ送っていない中身だけ。同じ図が2枚あっても1つと数える。
		const fresh = new Map<string, Blob>();
		for (const blob of [doc, ...figs.map((fig) => fig.blob)]) {
			if (!known.has(blob.name)) fresh.set(blob.name, blob);
		}
		if (fresh.size > room) {
			// 途中まで送ることはしない。前の版があれば、それを出し続ける。
			waiting.push(slug);
			if (sent.index[slug]) next[slug] = sent.index[slug];
			continue;
		}
		room -= fresh.size;
		for (const { name, bytes } of fresh.values()) {
			known.add(name);
			queue.push({ key: blobKey(name), value: bytes });
		}
		next[slug] = {
			title,
			doc: doc.name,
			figs: Object.fromEntries(figs.map(({ file, blob }) => [file, blob.name])),
		};
	}

	await gate.putAll(queue, async (key) => {
		sent.blobs.push(key.slice(blobKey("").length));
		await save();
	});
	// 目次は、中身が全部そろってから書く。変わっていなければ書かない。
	// KV は、書いた直後に前の値を返すことがある。控えと違っていた回は、同じに見えても書く。
	const changed = differed || JSON.stringify(next) !== JSON.stringify(sent.index);
	if (changed) {
		await gate.putAll([{ key: INDEX_KEY, value: encode(next) }]);
		sent.index = next;
		sent.indexAt = Date.now();
		await save();
	}
	return { written: queue.length + (changed ? 1 : 0), waiting };
}

const namesIn = (index: NotesIndex) =>
	new Set(Object.values(index).flatMap(({ doc, figs }) => [doc, ...Object.values(figs)]));

/** どのノートからも使われなくなったものを消す。 */
export async function sweep(sent: Sent, gate: Gate, save = noSave) {
	await readIndex(sent, gate, save);
	// 前の目次がまだ見えている間に消すと、そこから指している中身がなくなる。
	if (Date.now() - sent.indexAt < 10 * 60 * 1000) {
		throw new Error("目次を書いてから10分たっていません。あとで実行してください");
	}
	const used = namesIn(sent.index);
	const unused = sent.blobs.filter((name) => !used.has(name));
	const batch = unused.slice(0, await gate.deletesLeft());
	await gate.deleteAll(batch.map(blobKey), async (key) => {
		sent.blobs = sent.blobs.filter((name) => blobKey(name) !== key);
		await save();
	});
	return { deleted: batch.length, left: unused.length - batch.length };
}

/** 控えと、実際に置いてあるキーを突き合わせる。月に1回で足りる。 */
export async function check(sent: Sent, gate: Gate) {
	const actual = new Set(await gate.list());
	const expected = new Set(sent.blobs.map(blobKey));
	if (sent.indexAt > 0) expected.add(INDEX_KEY);
	return {
		missing: [...expected].filter((key) => !actual.has(key)),
		unknown: [...actual].filter((key) => key !== NOTICE_KEY && !expected.has(key)),
	};
}
