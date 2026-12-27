import { env } from "cloudflare:workers";
import { json } from "../http.ts";
import { type Member, requireMember } from "../users.ts";
import { readBlob } from "./blobs.ts";
import { INDEX_KEY, type NotesIndex, NOTICE_KEY } from "./format.ts";

const FIGURE_TYPES: Record<string, string> = {
	png: "image/png",
	webp: "image/webp",
	jpg: "image/jpeg",
};

async function requirePaid(request: Request): Promise<Member | Response> {
	const member = await requireMember(request);
	if (member instanceof Response || member.paid) return member;
	return json({ error: "paid_only" }, 403, member.cookies);
}

/** ノートの一覧とお知らせ。KV の list は使わず、目次のキーを読む。 */
export async function listNotes(request: Request): Promise<Response> {
	const member = await requirePaid(request);
	if (member instanceof Response) return member;
	const [index, notice, reads] = await Promise.all([
		env.NOTES.get<NotesIndex>(INDEX_KEY, "json"),
		env.NOTES.get(NOTICE_KEY),
		env.DB.prepare("SELECT slug FROM note_reads WHERE user_id = ?")
			.bind(member.userId)
			.all<{ slug: string }>(),
	]);
	const done = new Set(reads.results.map(({ slug }) => slug));
	const notes = Object.entries(index ?? {}).map(([slug, { title }]) => ({
		slug,
		title,
		read: done.has(slug),
	}));
	return json({ notes, notice }, 200, member.cookies);
}

export async function readNote(request: Request, slug: string): Promise<Response> {
	const member = await requirePaid(request);
	if (member instanceof Response) return member;
	const index = await env.NOTES.get<NotesIndex>(INDEX_KEY, "json");
	const entry = index && Object.hasOwn(index, slug) ? index[slug] : undefined;
	if (!entry) return json({ error: "not_found" }, 404, member.cookies);
	const text = await readBlob(entry.doc);
	if (!text) {
		console.error({ event: "note_missing", slug, blob: entry.doc });
		return json({ error: "try_again" }, 503, member.cookies);
	}
	// 2回目からは1行も書かない。
	await env.DB.prepare(
		"INSERT INTO note_reads (slug, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
	)
		.bind(slug, member.userId)
		.run();
	const note = { title: entry.title, text: new TextDecoder().decode(text), figs: entry.figs };
	return json(note, 200, member.cookies);
}

/** 図を1枚返す。名前は中身から作ってあるので、同じ名前の中身が変わることはない。 */
export async function readFigure(request: Request, name: string): Promise<Response> {
	const member = await requirePaid(request);
	if (member instanceof Response) return member;
	const body = await readBlob(name);
	if (!body) return json({ error: "not_found" }, 404, member.cookies);
	const headers = new Headers({
		"Content-Type": FIGURE_TYPES[name.split(".")[1] ?? ""] ?? "application/octet-stream",
		// 会員のブラウザにだけ覚えさせる。2回目からは Worker も R2 も使わない。
		"Cache-Control": "private, max-age=31536000, immutable",
		"X-Content-Type-Options": "nosniff",
	});
	for (const cookie of member.cookies) headers.append("Set-Cookie", cookie);
	return new Response(body, { headers });
}
