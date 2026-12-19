import type { SlashCommand } from "./bridgeContract";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** Read the gateway's command catalog, dropping records without a name. */
export function parseCommands(raw: unknown): SlashCommand[] {
	const record = isRecord(raw) ? raw : {};
	const list = Array.isArray(record.commands) ? record.commands : [];
	const commands: SlashCommand[] = [];
	for (const item of list) {
		if (!isRecord(item)) continue;
		const name = textOf(item.name);
		if (name === undefined || name === "") continue;
		const description = textOf(item.description);
		const argumentHint = textOf(item.argumentHint ?? item.argument_hint);
		commands.push({
			name,
			source: textOf(item.source) ?? "",
			...(description === undefined || description === "" ? {} : { description }),
			...(argumentHint === undefined || argumentHint === "" ? {} : { argumentHint }),
		});
	}
	return commands;
}
