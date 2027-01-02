import type { SecretMeta, SecretsAnswer, UpdateStatus } from "../bridge";

/** What stopping runs would stop, from the status document only. */
export function updateRunSummary(status: Pick<UpdateStatus, "runs" | "runsActive">): string {
	if (status.runsActive !== true) return "";
	const runs = (status.runs ?? []).filter((item) => item.workspace !== "");
	if (runs.length === 0) return "Runs are active";
	const total = runs.reduce((sum, item) => sum + Math.max(0, item.runs), 0);
	const workspaces = runs.map((item) => item.workspace).join(", ");
	return `${total} run${total === 1 ? "" : "s"} across ${workspaces}`;
}

export function secretCount(answer: SecretsAnswer): number {
	if (answer.effective.length > 0) return answer.effective.length;
	const names = new Set<string>();
	for (const secret of [...answer.global, ...answer.own]) names.add(secret.name);
	return names.size;
}

/** The scope a write targets, falling back to the source recorded on an effective row. */
export function secretScope(secret: SecretMeta): "global" | "workspace" {
	if (secret.scope === "global" || secret.scope === "install") return "global";
	if (secret.scope === "workspace") return "workspace";
	return secret.source === "global" ? "global" : "workspace";
}

export function parseHostsInput(value: string): string[] {
	return value
		.split(",")
		.map((host) => host.trim())
		.filter((host) => host !== "");
}

export function validSecretName(name: string): boolean {
	return /^[A-Z][A-Z0-9_]*$/.test(name);
}

export function normaliseSecretNameInput(value: string): string {
	return value
		.toUpperCase()
		.replace(/[^A-Z0-9_]/g, "")
		.slice(0, 128);
}

export function splitSecretHosts(value: string): string[] {
	return value
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) => host !== "");
}

export function secretLocations(
	substitution:
		| {
				headers?: boolean | undefined;
				query?: boolean | undefined;
				body?: boolean | undefined;
		  }
		| undefined,
): string[] {
	const locations: string[] = [];
	if (substitution?.headers === true) locations.push("headers");
	if (substitution?.query === true) locations.push("query");
	if (substitution?.body === true) locations.push("body");
	return locations;
}

export function secretLocationsLabel(secret: Pick<SecretMeta, "substitution">): string {
	const locations = secretLocations(secret.substitution);
	return locations.length === 0 ? "—" : locations.join(", ");
}
