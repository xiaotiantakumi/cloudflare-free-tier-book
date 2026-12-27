import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { blobName } from "../../src/notes/format.ts";
import { indexComesFirst } from "./mp4.ts";
import { type Blob, type Note, nothingSent, type Sent } from "./publish.ts";

async function readBlob(path: string): Promise<Blob> {
	const bytes = new Uint8Array(await readFile(path));
	return { name: await blobName(bytes, extname(path).slice(1)), bytes };
}

/** cf の1回の書き込みで送れるのは300MB まで（公式）。 */
const MAX_VIDEO = 300_000_000;

function checkVideo(file: string, bytes: Uint8Array): void {
	if (bytes.byteLength > MAX_VIDEO) throw new Error(`300MB を超えています: ${file}`);
	if (!indexComesFirst(bytes)) throw new Error(`目次が先頭にありません: ${file}`);
}

/** notes/（名前）/ に、note.txt と図を置いておく。題は note.txt の1行目。 */
export async function readNotes(root: string): Promise<Note[]> {
	const entries = await readdir(root, { withFileTypes: true });
	const slugs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	const notes: Note[] = [];
	for (const slug of slugs.sort()) {
		if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error(`使えない名前です: ${slug}`);
		const files = (await readdir(join(root, slug))).sort();
		const doc = await readBlob(join(root, slug, "note.txt"));
		const title = new TextDecoder().decode(doc.bytes).split("\n", 1)[0] ?? slug;
		const figs = [];
		for (const file of files.filter((f) => /\.(png|webp|jpg|mp4)$/.test(f))) {
			const blob = await readBlob(join(root, slug, file));
			if (file.endsWith(".mp4")) checkVideo(file, blob.bytes);
			figs.push({ file: basename(file), blob });
		}
		notes.push({ slug, title, doc, figs });
	}
	return notes;
}

export async function loadSent(path: string): Promise<Sent> {
	try {
		// 第10章の控えには files がないので、空で補う。
		return { ...nothingSent(), ...(JSON.parse(await readFile(path, "utf8")) as Partial<Sent>) };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return nothingSent();
		throw error;
	}
}

export async function saveSent(path: string, sent: Sent): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	// 書いている途中で止まっても前の控えが残るよう、別の名前で書いてから置き換える。
	await writeFile(`${path}.tmp`, `${JSON.stringify(sent, null, "\t")}\n`);
	await rename(`${path}.tmp`, path);
}
