import type { SandboxInfo } from "../gatewayData";
import type { WireEntry, WireUsage, WireUsageState } from "../wire";

export interface InspectorRow {
	label: string;
	value: string;
	strong?: boolean;
}

export interface InspectorRunInput {
	running: boolean;
	runStartedAt?: number | undefined;
	runElapsedMs?: number | undefined;
	model?: string | undefined;
	thinking?: string | undefined;
	queued: number;
	sandbox?: SandboxInfo | undefined;
	workspaceEngine?: string | undefined;
	workerUp?: boolean | undefined;
	workerError?: string | undefined;
	workerPid?: number | undefined;
}

export interface InspectorUsageInput {
	tokens?: number | undefined;
	cost?: number | undefined;
	usageDoc?: WireUsageState | undefined;
	entries?: readonly WireEntry[] | undefined;
	liveUsage?: WireUsage | undefined;
	contextWindow?: number | undefined;
}

export interface InspectorSessionInput {
	children?: string[] | undefined;
	subagents?: number | undefined;
	runsOk?: number | undefined;
	runsFailed?: number | undefined;
	filesTouched?: number | undefined;
	queued?: number | undefined;
}

export interface InspectorInput {
	run: InspectorRunInput;
	usage: InspectorUsageInput;
	session: InspectorSessionInput;
	now?: number | undefined;
}

export interface InspectorContext {
	percent: number;
	label: string;
	used: number;
	window: number;
}

export interface InspectorData {
	run: InspectorRow[];
	usage: InspectorRow[];
	context?: InspectorContext | undefined;
	session: InspectorRow[];
}

function compactTokens(value: number): string {
	if (value < 1000) return String(Math.round(value));
	if (value < 1_000_000) {
		const k = value / 1000;
		return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`;
	}
	return `${Math.round((value / 1_000_000) * 10) / 10}m`;
}

function formatClock(value: number): string {
	const date = new Date(value);
	const pad = (part: number) => String(part).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	const seconds = total % 60;
	const minutes = Math.floor(total / 60) % 60;
	const hours = Math.floor(total / 3600);
	if (hours > 0) return `${hours}h ${minutes}m`;
	if (minutes > 0) return `${minutes}m ${seconds}s`;
	return `${seconds}s`;
}

function usageDocTotals(usage: WireUsageState | undefined): {
	input: number;
	output: number;
	cacheRead: number;
	totalTokens: number;
	cost: number;
	found: boolean;
} {
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let totalTokens = 0;
	let cost = 0;
	let found = false;
	if (usage !== undefined) {
		for (const bucket of [usage.models, usage.tools]) {
			for (const entry of Object.values(bucket)) {
				found = true;
				input += entry.input ?? 0;
				output += entry.output ?? 0;
				cacheRead += entry.cacheRead ?? 0;
				totalTokens += entry.totalTokens ?? (entry.input ?? 0) + (entry.output ?? 0);
				cost += entry.cost?.total ?? 0;
			}
		}
	}
	return { input, output, cacheRead, totalTokens, cost, found };
}

function lastModelUsage(entries: readonly WireEntry[] | undefined): WireUsage | undefined {
	if (entries === undefined) return undefined;
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (entry?.kind !== "pi.assistant") continue;
		const message = entry.model?.[0];
		if (message?.usage !== undefined) return message.usage;
	}
	return undefined;
}

export function deriveInspector(input: InspectorInput): InspectorData {
	const run: InspectorRow[] = [];
	run.push({
		label: "state",
		value: input.run.running ? "running" : "idle",
		strong: true,
	});
	if (input.run.runStartedAt !== undefined && Number.isFinite(input.run.runStartedAt)) {
		run.push({
			label: "started",
			value: formatClock(input.run.runStartedAt),
		});
	}
	const elapsedMs =
		input.run.runElapsedMs !== undefined
			? input.run.runElapsedMs
			: input.run.runStartedAt !== undefined
				? Math.max(0, (input.now ?? Date.now()) - input.run.runStartedAt)
				: undefined;
	if (elapsedMs !== undefined) {
		run.push({ label: "elapsed", value: formatElapsed(elapsedMs) });
	}
	if (input.run.model !== undefined && input.run.model !== "" && input.run.model !== "none") {
		run.push({ label: "model", value: input.run.model });
	}
	if (
		input.run.thinking !== undefined &&
		input.run.thinking !== "" &&
		input.run.thinking !== "none"
	) {
		run.push({ label: "thinking", value: input.run.thinking });
	}
	run.push({ label: "queued", value: String(input.run.queued) });
	const engine =
		input.run.sandbox?.engine !== undefined && input.run.sandbox.engine !== ""
			? input.run.sandbox.engine
			: (input.run.workspaceEngine ?? "");
	if (engine !== "") run.push({ label: "engine", value: engine });
	if (input.run.sandbox?.status !== undefined && input.run.sandbox.status !== "") {
		run.push({ label: "sandbox", value: input.run.sandbox.status });
	}
	if (input.run.sandbox?.problem !== undefined && input.run.sandbox.problem !== "") {
		run.push({ label: "problem", value: input.run.sandbox.problem });
	}
	if (input.run.workerPid !== undefined) {
		run.push({ label: "worker", value: `pid ${input.run.workerPid}` });
	} else if (input.run.workerUp !== undefined) {
		run.push({ label: "worker", value: input.run.workerUp ? "up" : "down" });
	}
	if (input.run.workerError !== undefined && input.run.workerError !== "") {
		run.push({ label: "worker error", value: input.run.workerError });
	}

	const usageDoc = usageDocTotals(input.usage.usageDoc);
	const modelUsage = input.usage.liveUsage ?? lastModelUsage(input.usage.entries);
	const usage: InspectorRow[] = [];
	if (usageDoc.found || modelUsage !== undefined) {
		const inputTokens = usageDoc.found ? usageDoc.input : (modelUsage?.input ?? 0);
		const outputTokens = usageDoc.found ? usageDoc.output : (modelUsage?.output ?? 0);
		usage.push({ label: "input", value: `${compactTokens(inputTokens)} tok` });
		usage.push({ label: "output", value: `${compactTokens(outputTokens)} tok` });
	}
	if (input.usage.tokens !== undefined && input.usage.tokens > 0) {
		usage.push({ label: "tokens", value: `${compactTokens(input.usage.tokens)} tok` });
	} else if (usageDoc.found && usageDoc.totalTokens > 0) {
		usage.push({
			label: "tokens",
			value: `${compactTokens(usageDoc.totalTokens)} tok`,
		});
	} else if (modelUsage?.totalTokens !== undefined && modelUsage.totalTokens > 0) {
		usage.push({
			label: "tokens",
			value: `${compactTokens(modelUsage.totalTokens)} tok`,
		});
	}
	const costValue =
		input.usage.cost !== undefined
			? input.usage.cost
			: usageDoc.found
				? usageDoc.cost
				: modelUsage?.cost?.total;
	if (costValue !== undefined) {
		usage.push({
			label: "cost",
			value: `$${costValue.toFixed(2)}`,
			strong: true,
		});
	}
	let context: InspectorContext | undefined;
	if (input.usage.contextWindow !== undefined && input.usage.contextWindow > 0) {
		const used =
			modelUsage !== undefined
				? (modelUsage.input ?? 0) + (modelUsage.cacheRead ?? 0)
				: usageDoc.found
					? usageDoc.input + usageDoc.cacheRead
					: undefined;
		if (used !== undefined) {
			const percent = Math.max(
				0,
				Math.min(100, Math.round((used / input.usage.contextWindow) * 100)),
			);
			const label = `${compactTokens(used)} / ${compactTokens(input.usage.contextWindow)}`;
			context = { percent, label, used, window: input.usage.contextWindow };
			usage.push({ label: "context", value: label });
		}
	}

	const session: InspectorRow[] = [];
	if (input.session.runsOk !== undefined || input.session.runsFailed !== undefined) {
		session.push({
			label: "runs",
			value: `${input.session.runsOk ?? 0} ok · ${input.session.runsFailed ?? 0} failed`,
		});
	}
	if (input.session.queued !== undefined && input.session.queued > 0) {
		session.push({ label: "queued", value: String(input.session.queued) });
	}
	const subagents =
		input.session.children !== undefined
			? input.session.children.length
			: input.session.subagents;
	if (subagents !== undefined) {
		session.push({ label: "subagents", value: String(subagents) });
	}
	if (input.session.filesTouched !== undefined) {
		session.push({ label: "files touched", value: String(input.session.filesTouched) });
	}

	return {
		run,
		usage,
		...(context === undefined ? {} : { context }),
		session,
	};
}
