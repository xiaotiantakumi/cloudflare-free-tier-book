/** YouTube のプレーヤーの URL。視聴の記録が残りにくい、プライバシー強化モードの住所を使う。 */
export function embedUrl(id) {
	if (!/^[\w-]{11}$/.test(id)) throw new Error("動画の ID の形が違います");
	return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`;
}
