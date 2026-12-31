/**
 * The secrets control says a workspace can use, as the model is told about them: names,
 * descriptions, allowed hosts, substitution locations and placeholders. The values are never
 * here — a substitute engine keeps them host-side, and an environment engine puts them in the
 * guest's process environment. See docs/adr/0021-a-vault-for-tool-secrets.md.
 */
import type { Substitution } from "./protocol.ts";

export interface SecretInfo {
	name: string;
	description: string;
	hosts: readonly string[];
	delivery: "substitute" | "environment";
	/** The literal the guest's NAME variable holds on a substitute engine. Empty for env. */
	placeholder: string;
	/** Where substitution applies. Present for substitute delivery, absent for env. */
	substitution?: Substitution | undefined;
	/** Free-form format suggestion; never enforced. */
	format?: string | undefined;
}

export const DEFAULT_SUBSTITUTION: Substitution = {
	headers: true,
	query: false,
	body: false,
};

/** The checked locations as a short comma-separated list. */
export function substitutionLabel(substitution: Substitution | undefined): string {
	const value = substitution ?? DEFAULT_SUBSTITUTION;
	const locations: string[] = [];
	if (value.headers) locations.push("headers");
	if (value.query) locations.push("query");
	if (value.body) locations.push("body");
	return locations.join(", ");
}

function parseSubstitution(raw: unknown): Substitution {
	const record =
		typeof raw === "object" && raw !== null && !Array.isArray(raw)
			? (raw as Record<string, unknown>)
			: {};
	const flag = (value: unknown, fallback: boolean): boolean =>
		typeof value === "boolean" ? value : fallback;
	return {
		headers: flag(record["headers"], true),
		query: flag(record["query"], false),
		body: flag(record["body"], false),
	};
}

function parseSecret(item: unknown): SecretInfo | undefined {
	if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
	const record = item as Record<string, unknown>;
	const name = record["name"];
	if (typeof name !== "string" || name === "") return undefined;
	const hosts = Array.isArray(record["hosts"])
		? record["hosts"].filter((host): host is string => typeof host === "string")
		: [];
	const delivery = record["delivery"] === "environment" ? "environment" : "substitute";
	const rawPlaceholder = record["placeholder"];
	const placeholder =
		delivery === "substitute"
			? typeof rawPlaceholder === "string" && rawPlaceholder !== ""
				? rawPlaceholder
				: `$ACORND_${name}`
			: "";
	const substitution =
		delivery === "substitute" ? parseSubstitution(record["substitution"]) : undefined;
	const rawFormat = record["format"];
	const format = typeof rawFormat === "string" ? rawFormat : "";
	return {
		name,
		description: typeof record["description"] === "string" ? record["description"] : "",
		hosts,
		delivery,
		placeholder,
		...(substitution === undefined ? {} : { substitution }),
		...(format === "" ? {} : { format }),
	};
}

/** `--secrets` is a JSON array from control. A malformed answer means no section, not a crash. */
export function parseSecrets(raw: string | undefined): SecretInfo[] {
	if (raw === undefined || raw.trim() === "") return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const secrets: SecretInfo[] = [];
		for (const item of parsed) {
			const secret = parseSecret(item);
			if (secret !== undefined) secrets.push(secret);
		}
		return secrets;
	} catch {
		return [];
	}
}

/**
 * One prompt section. It says what exists and what a name is not; the tool that lists and
 * requests secrets arrives with the conversation surface. An empty set adds no section, so a
 * workspace with no secrets reads as if the feature were not there.
 */
export function secretSection(secrets: readonly SecretInfo[]): string | undefined {
	if (secrets.length === 0) return undefined;
	const hasSubstitute = secrets.some((secret) => secret.delivery === "substitute");
	const intro =
		"Secrets are available to commands as environment variables. A name is not its value: never print a secret, and never ask the user to paste one into the conversation. Use the secret tool to list them or ask the user to set one; the user enters the value in a card.";
	// The substitute rules only apply when there is a substitute secret; an environment-only
	// workspace must not be told that commands hold placeholders or need HTTPS substitution.
	const substitute = hasSubstitute
		? " For a substitute secret, the variable named NAME holds a literal placeholder: use $NAME in a shell, or send the literal placeholder directly; the placeholder text is not itself a variable. The placeholder is only a suggestion: if a form rejects it, ask for a different literal with the secret tool. Send it over HTTPS: a plain HTTP request is not substituted everywhere. ${NAME} and {{NAME}} are not placeholders and pass through. A minimal image may not have curl; install one or use the project's HTTPS client."
		: "";
	const lines = [`${intro}${substitute}`];
	for (const secret of secrets) {
		const description = secret.description.trim() === "" ? "" : `${secret.description.trim()} `;
		if (secret.delivery === "environment") {
			lines.push(
				`- ${secret.name}: ${description}The sandbox environment holds the real value.`,
			);
			continue;
		}
		const locations = substitutionLabel(secret.substitution);
		const substitution = locations === "" ? "" : ` It substitutes in ${locations}.`;
		const format =
			secret.format !== undefined && secret.format.trim() !== ""
				? ` Format hint "${secret.format.trim()}".`
				: "";
		const how =
			secret.hosts.length === 0
				? `${secret.name} is set to the literal ${secret.placeholder}; it is not delivered to the sandbox.${substitution}${format}`
				: `${secret.name} is set to the literal ${secret.placeholder}; use $${secret.name} in a shell or send ${secret.placeholder} directly for ${secret.hosts.join(", ")} over HTTPS.${substitution}${format}`;
		lines.push(`- ${secret.name}: ${description}${how}`);
	}
	return lines.join("\n");
}
