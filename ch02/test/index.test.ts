import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

it("D1 につながり、検証用の設定で動いている", async () => {
	const response = await exports.default.fetch("https://example.com/api/health");
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ ok: true, stage: "development" });
});

it("知らない API は 404 を返す", async () => {
	const response = await exports.default.fetch("https://example.com/api/nothing");
	expect(response.status).toBe(404);
});
