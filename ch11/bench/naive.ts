// 素直に作った版。公開のたびに、図も本文も目次も全部書く。回数を比べるために残してある。
import type { Kv } from "../scripts/lib/gate.ts";
import type { Note } from "../scripts/lib/publish.ts";

export async function publishNaive(note: Note, titles: Record<string, string>, kv: Kv) {
	for (const { file, blob } of note.figs) await kv.put(`fig:${note.slug}:${file}`, blob.bytes);
	await kv.put(`body:${note.slug}`, note.doc.bytes);
	titles[note.slug] = note.title;
	await kv.put("index", new TextEncoder().encode(JSON.stringify(titles)));
}
