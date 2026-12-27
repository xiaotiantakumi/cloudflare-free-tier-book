import { env } from "cloudflare:workers";

/** Range の見出しを、R2 に渡す形に直す。範囲が1つでないものや、読めない形は「全部」と同じに扱う。 */
function wantedRange(request: Request): R2Range | undefined {
	const header = request.headers.get("Range") ?? "";
	const [, first, last] = header.match(/^bytes=(\d{0,15})-(\d{0,15})$/) ?? [];
	if (first) {
		const offset = Number(first);
		if (!last) return { offset };
		const length = Number(last) - offset + 1;
		return length > 0 ? { offset, length } : undefined;
	}
	return last ? { suffix: Number(last) } : undefined;
}

const isOutside = (range: R2Range, size: number) =>
	"suffix" in range ? range.suffix === 0 : (range.offset ?? 0) >= size;

/**
 * R2 のファイルを、頼まれた部分だけ返す。ファイルがなければ undefined。
 * R2 を読むのは1回。範囲がおかしいときだけ、大きさを知るために2回になる。
 */
export async function serveFile(
	request: Request,
	key: string,
	headers: Headers,
): Promise<Response | undefined> {
	const range = wantedRange(request);
	let object: R2ObjectBody | null;
	try {
		object = await env.FILES.get(key, range ? { range } : {});
	} catch (error) {
		// 範囲がファイルの外だと、R2 はエラーを投げる。大きさを添えて断る。
		const file = range && (await env.FILES.head(key));
		if (!file || !isOutside(range, file.size)) throw error;
		headers.set("Content-Range", `bytes */${file.size}`);
		headers.set("Cache-Control", "no-store");
		return new Response(null, { status: 416, headers });
	}
	if (!object) return undefined;
	headers.set("Accept-Ranges", "bytes");
	const sent = object.range;
	if (!range || !sent || !("offset" in sent)) return new Response(object.body, { headers });
	const first = sent.offset ?? 0;
	const last = first + (sent.length ?? object.size - first) - 1;
	headers.set("Content-Range", `bytes ${first}-${last}/${object.size}`);
	return new Response(object.body, { status: 206, headers });
}
