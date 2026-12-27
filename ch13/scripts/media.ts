// 公開する画像と動画を、軽くして public/media/ に置く。使い方: npm run media（ffmpeg が要る）
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { extname, join, parse } from "node:path";
import { exportVideo } from "./lib/video.ts";

const FROM = "media";
const TO = "public/media";
/** 画面の幅の小・中・大。スマートフォンは、見た目の2〜3倍の点で表示する。 */
const WIDTHS = [480, 960, 1600];

const kb = (path: string) => `${(statSync(path).size / 1000).toFixed(1)}KB`;

mkdirSync(TO, { recursive: true });
for (const file of readdirSync(FROM).sort()) {
	const from = join(FROM, file);
	const { name } = parse(file);
	if (extname(file) === ".mp4") {
		const { video, poster } = exportVideo(from, join(TO, name), { rate: "1M", mute: true });
		console.log(`${file} ${kb(from)} -> ${kb(video)}、表紙 ${kb(poster)}`);
		continue;
	}
	const sizes = WIDTHS.map((width) => {
		const to = join(TO, `${name}-${width}.webp`);
		const scale = ["-vf", `scale=${width}:-2`, "-c:v", "libwebp", "-quality", "80"];
		execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", from, ...scale, to]);
		return `${width}: ${kb(to)}`;
	});
	console.log(`${file} ${kb(from)} -> ${sizes.join("、")}`);
}
