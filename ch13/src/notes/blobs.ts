import { env } from "cloudflare:workers";
import { workerFiles } from "../files/worker.ts";
import { blobKey, fileKey } from "./format.ts";

/** 本文や図を1つ読む。R2 になければ、引っ越し前の置き場の KV を見る。 */
export async function readBlob(name: string): Promise<Uint8Array | null> {
	const file = await workerFiles().get(fileKey(name));
	if (file) return file;
	const old = await env.NOTES.get(blobKey(name), "arrayBuffer");
	return old && new Uint8Array(old);
}
