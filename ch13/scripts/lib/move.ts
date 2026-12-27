import type { FileItem } from "../../src/files/guard.ts";
import { blobKey, blobName, fileKey } from "../../src/notes/format.ts";
import { deleteFromKv, namesIn, type Sent, type Stores, waitForIndex } from "./publish.ts";

/** KV にだけある中身を、R2 に写す。KV からはまだ消さない。 */
export async function copyToFiles(sent: Sent, { kv, files, save }: Stores, limit = 100) {
	const used = namesIn(sent.index);
	const moved = new Set(sent.files);
	const rest = sent.blobs.filter((name) => used.has(name) && !moved.has(name));
	const batch = rest.slice(0, Math.min(limit, await files.writesLeft()));
	const broken: string[] = [];
	const items: FileItem[] = [];
	for (const name of batch) {
		const bytes = await kv.get(blobKey(name));
		// 名前は中身から作ってある。読んだものから作り直して合わなければ、写さない。
		if (bytes && (await blobName(new Uint8Array(bytes), name.split(".")[1] ?? "")) === name) {
			items.push({ key: fileKey(name), parts: [bytes] });
		} else broken.push(name);
	}
	await files.putAll(items, async (key) => {
		sent.files.push(key.slice(fileKey("").length));
		await save?.();
	});
	// 控えに残すと「送信ずみ」とみなされる。外しておけば、次の公開で手元の原稿から送り直す。
	sent.blobs = sent.blobs.filter((name) => !broken.includes(name));
	await save?.();
	return { copied: items.length, left: rest.length - items.length, broken };
}

/** R2 に本当にあると確かめたものだけを、KV から消す。1日の枠の分ずつ進む。 */
export async function drainKv(sent: Sent, stores: Stores) {
	waitForIndex(sent);
	const inFiles = new Set(await stores.files.list(fileKey("")));
	const ready = sent.blobs.filter((name) => inFiles.has(fileKey(name)));
	const deleted = await deleteFromKv(ready, sent, stores);
	return { deleted, left: sent.blobs.length };
}
