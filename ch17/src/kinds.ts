/** 数える失敗の一覧。ここに無い名前は other にまとめ、受け取った文は残さない。
 *  floor はこの件数未満なら騒がない線、ratio はふだんの何倍で騒ぐか。
 *  ratio が 0 なら、ふだんと比べずに floor だけで決める。 */
export const KINDS = {
	token_expired: { label: "期限切れの通行証", floor: 100, ratio: 3 },
	token_signature: { label: "署名の合わない通行証", floor: 10, ratio: 3 },
	webhook_signature: { label: "支払い通知の署名の失敗", floor: 1, ratio: 0 },
	webhook_failed: { label: "支払い通知の処理の失敗", floor: 1, ratio: 0 },
	server_error: { label: "サーバーの中のエラー", floor: 5, ratio: 3 },
	other: { label: "分類できない失敗", floor: 10, ratio: 3 },
} as const;

export type Kind = keyof typeof KINDS;

export const toKind = (name: string): Kind =>
	Object.hasOwn(KINDS, name) ? (name as Kind) : "other";
