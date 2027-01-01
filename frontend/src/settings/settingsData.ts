import type { Person, PersonLink, SecretMeta, SecretsAnswer, UpdateStatus } from "../bridge";

/** An empty personal model list means every model this install allows, not none. */
export function personModelsLabel(person: Pick<Person, "role" | "models">): string {
	const models = person.models ?? [];
	if (person.role === "admin" || models.length === 0) return "all models";
	return models.join(", ");
}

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

/** What a person may run, in the page's words. */
export function personMayRun(person: Pick<Person, "role" | "models">): string {
	const models = person.models ?? [];
	if (person.role === "admin") return "runs every model: the install is theirs";
	if (models.length === 0) return "may run every model";
	if (models.length === 1) return `may run 1 model: ${models[0] ?? ""}`;
	return `may run ${models.length} models`;
}

/** When somebody was last here, or that they have never been. */
export function personSeenLine(person: Pick<Person, "state" | "last_seen">): string {
	if (person.last_seen !== undefined && person.last_seen !== "") {
		return `last seen ${person.last_seen}`;
	}
	if (person.state === "invited") return "has not signed in yet";
	return "";
}

export function personSummaryLine(person: Person): string {
	const parts = [personMayRun(person), personSeenLine(person)];
	if (person.created !== undefined && person.created !== "") {
		parts.push(`created ${person.created}`);
	}
	return parts.filter((part) => part !== "").join(" · ");
}

export function personHasCredential(person: Pick<Person, "has_password" | "passkeys">): boolean {
	return person.has_password === true || (person.passkeys ?? []).length > 0;
}

/** An active or invited person with no password and no passkey needs a link to get in. */
export function personNeedsLink(person: Person): boolean {
	return person.state !== "revoked" && !personHasCredential(person);
}

export function personCredentialLine(person: Person): string {
	return personNeedsLink(person) ? "No credential — create a link" : "";
}

export function personLinkLine(link: PersonLink): string {
	const kind = link.kind === "reset" ? "Reset" : "Invite";
	return `${kind} link open · expires ${link.expires}`;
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

/** Delivery comes from the workspace engine, never from the stored flags. */
export function secretDeliveryTag(substitutes: boolean): "substitute" | "env" {
	return substitutes ? "substitute" : "env";
}

/** Exact locations for a substitute engine; an env engine never claims substitution. */
export function secretLocationsLabel(
	secret: Pick<SecretMeta, "substitution">,
	substitutes: boolean,
): string {
	if (!substitutes) return "env";
	const locations = secretLocations(secret.substitution);
	return locations.length === 0 ? "—" : locations.join(", ");
}
