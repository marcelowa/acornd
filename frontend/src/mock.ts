/** Static UI state for the spike window: sessions, inspector numbers and picker lists. */
export interface SessionRow {
	id: string;
	title: string;
	tone: "run" | "ok" | "idle" | "warn" | "err";
	age: string;
	cost: string;
	child?: boolean;
}

export const sessions: SessionRow[] = [
	{ id: "1", title: "Refactor the SSE hub", tone: "run", age: "2m", cost: "$0.42" },
	{ id: "1a", title: "stream audit", tone: "run", age: "1m", cost: "$0.09", child: true },
	{ id: "1b", title: "hub tests", tone: "idle", age: "3m", cost: "$0.14", child: true },
	{ id: "2", title: "Budget page: images", tone: "run", age: "4m", cost: "$0.19" },
	{ id: "3", title: "Fixture drift in wire tests", tone: "ok", age: "1h 12m", cost: "$1.18" },
	{ id: "4", title: "ADR 0041 review", tone: "warn", age: "3h", cost: "$2.71" },
	{ id: "5", title: "Sandbox wake hang", tone: "err", age: "18:11", cost: "$0.63" },
	{ id: "6", title: "Vault rotation notes", tone: "idle", age: "15:40", cost: "$0.03" },
];

export const modelGroups: { provider: string; models: string[] }[] = [
	{ provider: "Anthropic", models: ["sonnet-4.5", "haiku-4.5", "opus-4.5"] },
	{ provider: "OpenAI", models: ["gpt-5.2", "gpt-5.2-mini", "o4-mini"] },
	{ provider: "Google", models: ["gemini-2.5-pro", "gemini-2.5-flash"] },
];

export const agents: { name: string; description: string }[] = [
	{ name: "general", description: "General assistant" },
	{ name: "reviewer", description: "diff review" },
	{ name: "tester", description: "tests only" },
	{ name: "writer", description: "docs" },
];

export const efforts = ["off", "low", "medium", "high"];
