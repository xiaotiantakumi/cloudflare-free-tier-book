// 会員向けの動画を軽くして、ノートのフォルダに置く。ffmpeg が要る。
// 使い方: npm run video -- <元の動画> notes/pages/average/01
import { statSync } from "node:fs";
import { exportVideo } from "./lib/video.ts";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("元の動画と、置く場所を指定してください");
const mb = (path: string) => `${(statSync(path).size / 1e6).toFixed(1)}MB`;
const { video, poster } = exportVideo(from, to, { rate: "2M" });
console.log(`${mb(from)} -> ${mb(video)}（${video}、${poster}）`);
