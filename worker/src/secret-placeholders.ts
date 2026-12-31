/**
 * Set secret placeholders on an existing microsandbox sandbox through the SDK.
 *
 * The gateway calls this when its default placeholder changes or a secret's literal changes.
 * It receives only names and placeholder strings on stdin, never secret values, and asks the
 * engine to apply them at the sandbox's next start. The caller stops a running sandbox so the
 * next start picks them up.
 */
import { Sandbox } from "microsandbox";
import { checkEngineVersion } from "./microsandbox.ts";

interface PlaceholderInput {
	sandbox: string;
	secrets: Array<{ name: string; placeholder: string }>;
}

function parseInput(raw: string): PlaceholderInput {
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("placeholder input must be an object");
	}
	const record = parsed as Record<string, unknown>;
	const sandbox = record["sandbox"];
	const secrets = record["secrets"];
	if (typeof sandbox !== "string" || sandbox === "") {
		throw new Error("placeholder input needs a sandbox name");
	}
	if (!Array.isArray(secrets)) {
		throw new Error("placeholder input needs a secrets list");
	}
	const out: Array<{ name: string; placeholder: string }> = [];
	for (const item of secrets) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new Error("each placeholder entry must be an object");
		}
		const entry = item as Record<string, unknown>;
		if (typeof entry["name"] !== "string" || typeof entry["placeholder"] !== "string") {
			throw new Error("each placeholder entry needs a name and placeholder");
		}
		out.push({ name: entry["name"], placeholder: entry["placeholder"] });
	}
	return { sandbox, secrets: out };
}

async function main(): Promise<void> {
	await checkEngineVersion();
	const input = parseInput(await Bun.stdin.text());
	if (input.secrets.length === 0) {
		console.log(JSON.stringify({ sandbox: input.sandbox, changed: 0 }));
		return;
	}
	const sandbox = await Sandbox.get(input.sandbox);
	const secrets: Record<string, { placeholder: string }> = {};
	for (const secret of input.secrets) {
		secrets[secret.name] = { placeholder: secret.placeholder };
	}
	const plan = await sandbox.modify({ secrets, policy: "next_start" });
	if (plan.conflicts.length > 0) {
		throw new Error(
			`cannot set placeholders: ${plan.conflicts.map((item) => item.message).join("; ")}`,
		);
	}
	console.log(JSON.stringify({ sandbox: input.sandbox, status: plan.status }));
}

try {
	await main();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(message);
	process.exit(1);
}
