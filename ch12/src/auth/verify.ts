import { env } from "cloudflare:workers";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";

// 鍵の取得先は設定から決める。トークンの中に書かれた URL は使わない。
const keys = createRemoteJWKSet(new URL(`${env.WORKOS_API}/sso/jwks/${env.WORKOS_CLIENT_ID}`));

export type AccessToken = { userId: string; sessionId: string };

export type VerifyFailure =
	| "expired" // 期限切れ。毎日ふつうに起きる
	| "unknown_key" // 公開鍵の一覧に無い鍵。鍵の入れ替え直後か、偽物
	| "bad_signature" // 署名が合わない
	| "bad_alg" // 許していない署名方式
	| "bad_claims" // 発行者、client_id などが違う
	| "malformed" // JWT の形をしていない
	| "keys_unavailable"; // 公開鍵を取りに行けない

export class VerifyError extends Error {
	constructor(readonly reason: VerifyFailure) {
		super(reason);
	}
}

export async function verifyAccessToken(
	token: string,
	options: { allowExpired?: boolean } = {},
): Promise<AccessToken> {
	try {
		const { payload } = await jwtVerify(token, keys, {
			algorithms: ["RS256"],
			issuer: env.WORKOS_ISSUER,
			requiredClaims: ["sub", "sid", "iat", "exp"],
			...(options.allowExpired && { clockTolerance: "365 days" }),
		});
		// AuthKit のアクセストークンには既定で aud が無い。client_id で自分宛てかを見る。
		if (
			payload.client_id !== env.WORKOS_CLIENT_ID ||
			typeof payload.sub !== "string" ||
			typeof payload.sid !== "string"
		) {
			throw new VerifyError("bad_claims");
		}
		return { userId: payload.sub, sessionId: payload.sid };
	} catch (error) {
		throw error instanceof VerifyError ? error : new VerifyError(classify(error));
	}
}

function classify(error: unknown): VerifyFailure {
	if (error instanceof errors.JWTExpired) return "expired";
	if (error instanceof errors.JWKSNoMatchingKey) return "unknown_key";
	if (error instanceof errors.JWSSignatureVerificationFailed) return "bad_signature";
	if (error instanceof errors.JOSEAlgNotAllowed) return "bad_alg";
	if (error instanceof errors.JWTClaimValidationFailed) return "bad_claims";
	if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) return "malformed";
	return "keys_unavailable";
}
