// 解説ノートの置き方。Worker と手元のコマンドの両方が読む。

/** 目次の1件。本文と図は、中身から作った名前で指す。 */
export type NoteEntry = {
	title: string;
	doc: string;
	/** 本文の中の名前（01.png）から、置いてある名前へ。 */
	figs: Record<string, string>;
};
/** 目次。全部のノートを1つのキーに入れる。 */
export type NotesIndex = Record<string, NoteEntry>;

export const INDEX_KEY = "index";
export const NOTICE_KEY = "notice";
/** KV に置くときのキー。引っ越しが終わったら使わない。 */
export const blobKey = (name: string) => `blob:${name}`;
/** R2 に置くときのキー。 */
export const fileKey = (name: string) => `notes/${name}`;

/** 中身から名前を作る。中身が同じなら、いつ作っても同じ名前になる。 */
export async function blobName(bytes: Uint8Array<ArrayBuffer>, extension: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 32)}.${extension}`;
}
