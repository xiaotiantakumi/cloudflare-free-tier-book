/// <reference types="vite-plus/client" />
import { expect, it } from "vite-plus/test";
import { embedUrl } from "../public/youtube.js";

const pages = import.meta.glob<string>("../public/*.html", {
	query: "?raw",
	import: "default",
	eager: true,
});
const media = Object.keys(import.meta.glob("../public/media/*")).map((path) =>
	path.replace("../public", ""),
);
const tags = (name: string) =>
	Object.values(pages).flatMap((html) => html.match(new RegExp(`<${name}\\b[^>]*>`, "g")) ?? []);

it("動画は、押されるまで読み込まず、代わりの画像がある", () => {
	expect(tags("video").length).toBeGreaterThan(0);
	for (const tag of tags("video")) {
		expect(tag).toContain('preload="none"');
		expect(tag).toMatch(/poster="\/media\//);
		expect(tag).toContain("playsinline");
	}
});

it("開いただけで、よその画像やプレーヤーを読み込まない", () => {
	expect(tags("iframe")).toEqual([]);
	for (const tag of tags("img")) expect(tag).toMatch(/src="\/media\//);
});

it("画像は、表示する前に場所を空け、説明の文を持つ", () => {
	for (const tag of tags("img")) {
		expect(tag).toMatch(/width="\d+"\s+height="\d+"/);
		expect(tag).toContain("alt=");
	}
});

it("ページが指す画像と動画は、全部置いてある", () => {
	const used = Object.values(pages).flatMap((html) => html.match(/\/media\/[\w.-]+/g) ?? []);
	expect(used.length).toBeGreaterThan(5);
	for (const path of used) expect(media).toContain(path);
});

it("YouTube の動画の ID の形を確かめる", () => {
	expect(embedUrl("abc_DEF-123")).toBe(
		"https://www.youtube-nocookie.com/embed/abc_DEF-123?autoplay=1",
	);
	for (const id of ["", "short", 'abc"onload=1', "../../../../"]) {
		expect(() => embedUrl(id)).toThrow("ID");
	}
	const ids = Object.values(pages).flatMap((html) =>
		[...html.matchAll(/data-youtube="([^"]*)"/g)].map(([, id]) => id),
	);
	expect(ids.length).toBeGreaterThan(0);
	for (const id of ids) expect(() => embedUrl(id)).not.toThrow();
});
