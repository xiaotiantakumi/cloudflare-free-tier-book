import { execFileSync } from "node:child_process";

const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);

/** 動画を720p に軽くし、最初の場面を表紙の画像にする。rate は1秒あたりの上限（1M なら毎秒1Mb）。 */
export function exportVideo(from: string, to: string, { rate = "2M", mute = false } = {}) {
	const video = `${to}.mp4`;
	const poster = `${to}.webp`;
	const size = ["-vf", "scale=-2:720", "-pix_fmt", "yuv420p"];
	// 画質を決めて書き出し、動きが激しい所だけ上限で抑える。止まった画面は、上限よりずっと小さくなる。
	const quality = ["-c:v", "libx264", "-crf", "23", "-maxrate", rate, "-bufsize", rate];
	const sound = mute ? ["-an"] : ["-c:a", "aac", "-b:a", "96k"];
	// 目次を先頭に置く。末尾にあると、再生の前に末尾まで取りに行く。
	ffmpeg(["-i", from, ...size, ...quality, ...sound, "-movflags", "+faststart", video]);
	ffmpeg(["-i", from, "-frames:v", "1", "-vf", "scale=960:-2", "-quality", "80", poster]);
	return { video, poster };
}
