import type { FileGate, FileItem } from "../../src/files/guard.ts";
import {
	blobKey,
	fileKey,
	INDEX_KEY,
	type NotesIndex,
	NOTICE_KEY,
} from "../../src/notes/format.ts";
import type { Gate, Item } from "./gate.ts";

/** 手元のフォルダから読んだノート1つ。名前は中身から作ってある。 */
export type Blob = { name: string; bytes: Uint8Array };
export type Note = { slug: string; title: string; doc: Blob; figs: { file: string; blob: Blob }[] };

/** 控え。blobs は KV に、files は R2 に置いてある中身の名前。 */
export type Sent = { index: NotesIndex; blobs: string[]; files: string[]; indexAt: number };
export const nothingSent = (): Sent => ({ index: {}, blobs: [], files: [], indexAt: 0 });

export type Stores = {
	kv: Gate;
	files: FileGate;
	/** 新しい中身の置き場。何も書かなければ、全部 R2 に置く。 */
	placeOf?: (name: string) => "kv" | "r2";
	/** 控えをファイルに残す処理。1つ送る（消す）たびに呼ぶので、途中で止めても続きから進む。 */
	save?: () => Promise<void>;
};

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/**
 * 置いてある目次を読み、控えと違えば控えを合わせる。違っていたかを返す。
 * 目次を書いた直後に止まると、控えだけが古くなる。そのまま片づけると、公開中の中身を消してしまう。
 */
async function readIndex(sent: Sent, { kv, save }: Stores): Promise<boolean> {
	const live = await kv.get(INDEX_KEY);
	const text = live && new TextDecoder().decode(live);
	if (!text || text === JSON.stringify(sent.index)) return false;
	sent.index = JSON.parse(text) as NotesIndex;
	sent.indexAt = Date.now();
	await save?.();
	return true;
}

/** フォルダの中身と置いてある中身をそろえる。送るのは、どちらにもないものだけ。 */
export async function publish(notes: Note[], sent: Sent, stores: Stores) {
	const { kv, files, placeOf = () => "r2", save } = stores;
	const differed = await readIndex(sent, stores);
	const known = new Set([...sent.blobs, ...sent.files]);
	const next: NotesIndex = {};
	const toKv: Item[] = [];
	const toFiles: FileItem[] = [];
	const waiting: string[] = [];
	// 最後に目次を書く1回分を、先に取っておく。
	const room = { kv: (await kv.writesLeft()) - 1, r2: await files.writesLeft() };

	for (const { slug, title, doc, figs } of notes) {
		// まだ送っていない中身だけ。同じ図が2枚あっても1つと数える。
		const fresh = new Map<string, Blob>();
		for (const blob of [doc, ...figs.map((fig) => fig.blob)]) {
			if (!known.has(blob.name)) fresh.set(blob.name, blob);
		}
		const need = { kv: 0, r2: 0 };
		for (const name of fresh.keys()) need[placeOf(name)]++;
		if (need.kv > room.kv || need.r2 > room.r2) {
			// 途中まで送ることはしない。前の版があれば、それを出し続ける。
			waiting.push(slug);
			if (sent.index[slug]) next[slug] = sent.index[slug];
			continue;
		}
		room.kv -= need.kv;
		room.r2 -= need.r2;
		for (const { name, bytes } of fresh.values()) {
			known.add(name);
			if (placeOf(name) === "kv") toKv.push({ key: blobKey(name), value: bytes });
			else toFiles.push({ key: fileKey(name), parts: [bytes] });
		}
		next[slug] = {
			title,
			doc: doc.name,
			figs: Object.fromEntries(figs.map(({ file, blob }) => [file, blob.name])),
		};
	}

	// 台帳に載せる一覧は、cf の引数1つで渡る。長すぎると cf を起動できないので、500個ずつに分ける。
	for (let i = 0; i < toFiles.length; i += 500) {
		await files.putAll(toFiles.slice(i, i + 500), async (key) => {
			sent.files.push(key.slice(fileKey("").length));
			await save?.();
		});
	}
	await kv.putAll(toKv, async (key) => {
		sent.blobs.push(key.slice(blobKey("").length));
		await save?.();
	});
	// 目次は、中身が全部そろってから書く。変わっていなければ書かない。
	// KV は、書いた直後に前の値を返すことがある。控えと違っていた回は、同じに見えても書く。
	const changed = differed || JSON.stringify(next) !== JSON.stringify(sent.index);
	if (changed) {
		await kv.putAll([{ key: INDEX_KEY, value: encode(next) }]);
		sent.index = next;
		sent.indexAt = Date.now();
		await save?.();
	}
	return { kv: toKv.length + (changed ? 1 : 0), r2: toFiles.length, waiting };
}

export const namesIn = (index: NotesIndex) =>
	new Set(Object.values(index).flatMap(({ doc, figs }) => [doc, ...Object.values(figs)]));

/** 前の目次がまだ見えている間に消すと、そこから指している中身がなくなる。 */
export function waitForIndex(sent: Sent): void {
	if (Date.now() - sent.indexAt < 10 * 60 * 1000) {
		throw new Error("目次を書いてから10分たっていません。あとで実行してください");
	}
}

/** KV から、今日の枠に入る分だけ消す。1つずつ、控えから外してから消す。 */
export async function deleteFromKv(names: string[], sent: Sent, { kv, save }: Stores) {
	const batch = names.slice(0, await kv.deletesLeft());
	await kv.deleteAll(batch.map(blobKey), async (key) => {
		sent.blobs = sent.blobs.filter((name) => blobKey(name) !== key);
		await save?.();
	});
	return batch.length;
}

/** どのノートからも使われなくなったものを、KV と R2 の両方から消す。 */
export async function sweep(sent: Sent, stores: Stores) {
	const { files, save } = stores;
	await readIndex(sent, stores);
	waitForIndex(sent);
	const used = namesIn(sent.index);
	const inKv = sent.blobs.filter((name) => !used.has(name));
	const inFiles = sent.files.filter((name) => !used.has(name));
	const deletedFromKv = await deleteFromKv(inKv, sent, stores);
	for (const name of inFiles) {
		sent.files = sent.files.filter((other) => other !== name);
		await save?.();
		await files.delete(fileKey(name));
	}
	return { kv: deletedFromKv, r2: inFiles.length, left: inKv.length - deletedFromKv };
}

/** 控えと、実際に置いてあるものを突き合わせる。月に1回で足りる。 */
export async function check(sent: Sent, { kv, files }: Stores) {
	const actual = new Set([...(await kv.list()), ...(await files.list(fileKey("")))]);
	const expected = new Set([...sent.blobs.map(blobKey), ...sent.files.map(fileKey)]);
	if (sent.indexAt > 0) expected.add(INDEX_KEY);
	// 目次が指しているのに、控えのどちらにもない名前。写すときに壊れていて外したものなど。
	const known = new Set([...sent.blobs, ...sent.files]);
	for (const name of namesIn(sent.index)) if (!known.has(name)) expected.add(fileKey(name));
	return {
		missing: [...expected].filter((key) => !actual.has(key)),
		unknown: [...actual].filter((key) => key !== NOTICE_KEY && !expected.has(key)),
	};
}
