import { workerFiles } from "../files/worker.ts";
import { fileKey } from "./format.ts";

/** 本文を1つ読む。引っ越しが終わったので、KV は見ない。 */
export async function readBlob(name: string): Promise<Uint8Array | null> {
	return workerFiles().get(fileKey(name));
}
