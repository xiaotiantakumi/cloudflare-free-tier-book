import { base64url } from "jose";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function importKey(secret: string): Promise<CryptoKey> {
	const raw = base64url.decode(secret);
	if (raw.byteLength !== 32) {
		throw new Error("COOKIE_KEY must be 32 bytes in base64url");
	}
	return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** 値を暗号化する。label（Cookie の名前）が違うと開けない。 */
export async function seal(value: string, label: string, secret: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const box = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: encoder.encode(label) },
		await importKey(secret),
		encoder.encode(value),
	);
	return `${base64url.encode(iv)}.${base64url.encode(new Uint8Array(box))}`;
}

/** 開けなければ undefined。鍵が違う場合も、書き換えられた場合も区別しない。 */
export async function unseal(
	sealed: string,
	label: string,
	secret: string,
): Promise<string | undefined> {
	const key = await importKey(secret);
	const [iv, box] = sealed.split(".");
	if (!iv || !box) {
		return undefined;
	}
	try {
		const plain = await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: base64url.decode(iv),
				additionalData: encoder.encode(label),
			},
			key,
			base64url.decode(box),
		);
		return decoder.decode(plain);
	} catch {
		return undefined;
	}
}
