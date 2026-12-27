// Workers AI の1回分の Neurons を、料金表の単価から計算する。2026-12-26 に確認した値。
/** 100万トークンあたりの Neurons。[入力, 出力] */
const PRICES: Record<string, [input: number, output: number]> = {
	"@cf/ibm-granite/granite-4.0-h-micro": [1542, 10_158],
	"@cf/google/gemma-4-26b-a4b-it": [9091, 27_273],
	"@cf/zai-org/glm-4.7-flash": [5500, 36_400],
	"@cf/openai/gpt-oss-20b": [18_182, 27_273],
	"@cf/meta/llama-3.3-70b-instruct-fp8-fast": [26_668, 204_805],
};
const FREE = 10_000;

export function neurons(model: string, input: number, output: number): number {
	const [inputPrice, outputPrice] = PRICES[model]!;
	return (input * inputPrice + output * outputPrice) / 1e6;
}

if (import.meta.main) {
	for (const [input, output] of [
		[500, 300],
		[1500, 400],
	] as const) {
		console.log(`入力${input}・出力${output}トークン`);
		for (const model of Object.keys(PRICES)) {
			const one = neurons(model, input, output);
			console.log(`  ${model}  1回 ${one.toFixed(1)}  1日 ${Math.floor(FREE / one)}回`);
		}
	}
}
