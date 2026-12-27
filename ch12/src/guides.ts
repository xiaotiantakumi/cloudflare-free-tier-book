import guides from "./guides.json" with { type: "json" };

export type Guide = { by: string; text: string };

const byId = new Map<string, Guide>(Object.entries(guides));

/** 人が確かめて公開した、詳しい解説。下書きはここに入っていない。 */
export function findGuide(id: string): Guide | undefined {
	const guide = byId.get(id);
	return guide && { by: guide.by, text: guide.text };
}
