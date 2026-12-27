/** MP4 の目次（moov）が、映像の中身（mdat）より前にあるか。 */
export function indexComesFirst(bytes: Uint8Array): boolean {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let at = 0;
	while (at + 16 <= bytes.byteLength) {
		// 部品は、大きさ4バイト、名前4バイト、中身の順に並ぶ。
		const name = new TextDecoder().decode(bytes.subarray(at + 4, at + 8));
		if (name === "moov") return true;
		if (name === "mdat") return false;
		const size = view.getUint32(at);
		// 4GB を超える部品は、大きさが1になり、続く8バイトに本当の大きさが入る。
		const actual = size === 1 ? Number(view.getBigUint64(at + 8)) : size;
		if (actual < 8) return false;
		at += actual;
	}
	return false;
}
