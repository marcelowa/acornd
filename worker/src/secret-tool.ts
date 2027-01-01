import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { log, type Frame, type SecretInfo, type Substitution } from "./protocol.ts";
import { DEFAULT_SUBSTITUTION, substitutionLabel } from "./secrets.ts";

/**
 * The `secret` tool: what a workspace may use, and the one way a value can reach the vault
 * from a conversation. The value never comes back here — the card posts it to the gateway,
 * which writes it, and this side only learns the outcome. See
 * docs/adr/0021-a-vault-for-tool-secrets.md.
 */
interface PendingAnswer {
	resolve: (answer: SecretAnswer) => void;
}

interface PendingList {
	resolve: (answer: SecretListAnswer) => void;
}

export interface SecretAnswer {
	cancelled: boolean;
	/**
	 * The request was persisted to the durable pending queue; nothing else on this answer is
	 * live yet (no scope, no restart, no one-time placeholder). The real outcome arrives later,
	 * in a new prompt to this conversation, once the user answers.
	 */
	queued?: boolean | undefined;
	/** This queued acknowledgement is for a one-time request. Only meaningful with `queued`. */
	oneTime?: boolean | undefined;
	/** The request this answers asked to remove a secret, not to set one. */
	remove?: boolean | undefined;
	scope?: "global" | "workspace" | undefined;
	restartRequired?: boolean | undefined;
	restartKind?: "worker" | "sandbox" | "worker-sandbox" | undefined;
	substitution?: Substitution | undefined;
	placeholder?: string | undefined;
	format?: string | undefined;
	reason?: string | undefined;
}

export interface SecretListAnswer {
	secrets: SecretInfo[];
	reason?: string | undefined;
}

/** The `secret list` tool's answer. Exported so its wording is tested without a worker. */
export function formatList(answer: SecretListAnswer): string {
	if (answer.reason !== undefined && answer.reason !== "") {
		return `Could not read the secrets: ${answer.reason}`;
	}
	const secrets = answer.secrets ?? [];
	if (secrets.length === 0) {
		return "No secrets are available to this workspace.";
	}
	const lines = [
		"Secrets available to commands here (the values are never shown):",
		...secrets.map((secret) => {
			const description = secret.description ? `: ${secret.description}` : "";
			const status = secret.status ? ` — ${secret.status}` : "";
			const delivery = secret.delivery ? ` (${secret.delivery})` : "";
			const hosts = secret.hosts?.length ? ` for ${secret.hosts.join(", ")} over HTTPS` : "";
			let substitution = "";
			let placeholder = "";
			let format = "";
			if (secret.delivery === "substitute") {
				const locations = substitutionLabel(secret.substitution);
				substitution = locations === "" ? "" : `; substitutes in ${locations}`;
				placeholder = secret.placeholder ? `; placeholder ${secret.placeholder}` : "";
				format =
					secret.format !== undefined && secret.format.trim() !== ""
						? `; format hint "${secret.format.trim()}"`
						: "";
			}
			return `- ${secret.name}${description}${status}${delivery}${hosts}${substitution}${placeholder}${format}`;
		}),
	];
	return lines.join("\n");
}

/** The queued acknowledgement's own wording, split out so `answerText` stays simple. */
function queuedText(answer: SecretAnswer, name: string): string {
	if (answer.remove === true) {
		return `Queued the request to remove ${name} for the user. Stop here; I will continue automatically after they answer.`;
	}
	const what = answer.oneTime === true ? `the one-time request for ${name}` : name;
	return `Queued ${what} for the user. Stop here; I will continue automatically when it is answered.`;
}

function restartText(answer: SecretAnswer, substitute: boolean): string {
	if (answer.restartKind === "worker-sandbox") {
		return " Stop here; the worker and sandbox will restart and I will continue automatically.";
	}
	if (answer.restartKind === "worker") {
		return " Stop here; the worker will restart and I will continue automatically.";
	}
	if (answer.restartKind === "sandbox" || answer.restartRequired === true) {
		return " Stop here; the sandbox will restart and I will continue automatically.";
	}
	return substitute ? " The running sandbox has it." : "";
}

/**
 * The `secret request` tool's answer. Exported so its wording is tested without a worker.
 * `name` is the request's own name: a queued acknowledgement carries no name of its own, since
 * it is the tool that already knows what it asked for.
 */
export function answerText(answer: SecretAnswer, name: string): string {
	if (answer.queued === true) return queuedText(answer, name);
	if (answer.cancelled) {
		const reason = answer.reason ? `: ${answer.reason}` : "";
		const end = answer.reason?.endsWith(".") ? "" : ".";
		return `Not ${answer.remove === true ? "removed" : "set"}${reason}${end}`;
	}
	const where = answer.scope === "global" ? "globally" : "to this workspace";
	const substitute = answer.substitution !== undefined;
	const details: string[] = [];
	if (substitute) {
		const locations = substitutionLabel(answer.substitution);
		if (locations !== "") details.push(`substitutes in ${locations}`);
		if (answer.placeholder !== undefined && answer.placeholder !== "") {
			details.push(`placeholder ${answer.placeholder}`);
		}
		if (answer.format !== undefined && answer.format.trim() !== "") {
			details.push(`format ${answer.format.trim()}`);
		}
	}
	const summary = details.length > 0 ? ` (${details.join("; ")})` : "";
	return `Saved ${where}${summary}.${restartText(answer, substitute)}`;
}

/** A queued request ends the turn: the answer arrives in a later message. */
function toolResult(answer: SecretAnswer, name: string) {
	return {
		output: [{ type: "text" as const, text: answerText(answer, name) }],
		...(answer.queued === true ? { control: { terminate: true } } : {}),
	};
}

/** What a worker holds of the secret tool. Its requests are its own: two workers share nothing. */
export interface Secrets {
	extension(): ReturnType<typeof defineExtension>;
	/** Control's answer to a request. Unknown ids are late answers to a dead tool; drop them. */
	answer(requestId: string, answer: SecretAnswer): void;
	answerList(requestId: string, answer: SecretListAnswer): void;
}

function normalizeSubstitution(
	input:
		| { headers?: boolean | undefined; query?: boolean | undefined; body?: boolean | undefined }
		| undefined,
): Substitution {
	return {
		headers: input?.headers ?? DEFAULT_SUBSTITUTION.headers,
		query: input?.query ?? DEFAULT_SUBSTITUTION.query,
		body: input?.body ?? DEFAULT_SUBSTITUTION.body,
	};
}

interface SecretRequest {
	/** Ask the user to remove the named secret; only the name goes with it. */
	remove: boolean;
	name: string;
	description: string;
	hosts: readonly string[];
	substitution?: Substitution | undefined;
	placeholder: string;
	format: string;
	/** A one-time value: never stored, single-use, delivered later as a literal placeholder. */
	oneTime: boolean;
}

/** The requests in flight, writing their frames through `write`. */
export function createSecrets(write: (frame: Frame) => void): Secrets {
	const answers = new Map<string, PendingAnswer>();
	const lists = new Map<string, PendingList>();
	let counter = 0;

	function nextRequestId(): string {
		counter += 1;
		return `s${counter}`;
	}

	function resolveSecretAnswer(requestId: string, answer: SecretAnswer): void {
		const pending = answers.get(requestId);
		if (pending === undefined) return;
		answers.delete(requestId);
		pending.resolve(answer);
	}

	function resolveSecretList(requestId: string, answer: SecretListAnswer): void {
		const pending = lists.get(requestId);
		if (pending === undefined) return;
		lists.delete(requestId);
		pending.resolve(answer);
	}

	function askForSecret(
		conversationId: string,
		toolCallId: string,
		request: SecretRequest,
	): Promise<SecretAnswer> {
		const requestId = nextRequestId();
		return new Promise<SecretAnswer>((resolve) => {
			answers.set(requestId, { resolve });
			write({
				type: "secret_request",
				id: requestId,
				conversationId,
				toolCallId,
				...(request.remove ? { action: "remove" as const } : {}),
				...(request.oneTime ? { oneTime: true } : {}),
				name: request.name,
				description: request.description,
				hosts: [...request.hosts],
				...(request.substitution === undefined
					? {}
					: { substitution: request.substitution }),
				...(request.placeholder === "" ? {} : { placeholder: request.placeholder }),
				...(request.format === "" ? {} : { format: request.format }),
			});
		});
	}

	function askForList(conversationId: string): Promise<SecretListAnswer> {
		const requestId = nextRequestId();
		return new Promise<SecretListAnswer>((resolve) => {
			lists.set(requestId, { resolve });
			write({ type: "secret_list", id: requestId, conversationId });
		});
	}

	async function askToRemove(conversationId: string, toolCallId: string, name: string) {
		const answer = await askForSecret(conversationId, toolCallId, {
			remove: true,
			name,
			description: "",
			hosts: [],
			placeholder: "",
			format: "",
			oneTime: false,
		});
		return toolResult(answer, name);
	}

	function extension() {
		return defineExtension({
			name: "acornd-secrets",
			tools: [
				defineTool({
					name: "secret",
					description:
						"List the secrets this workspace may use, or ask the user to set one. A value is never in this conversation: use request and the user enters it on a card; the request is queued until the user answers, so this call returns once it is queued and the turn ends, continuing automatically in a later message when they do. Set one_time to ask for a value that is never stored: used once, only available on a workspace that already has a running secrets proxy, and given as a literal placeholder in that later message, never here. Use remove with the name to ask the user to delete a stored secret; nothing is deleted until they confirm on a card, and the request is queued like any other. Never ask the user to paste a secret as text.",
					parameters: obj({
						action: oneOf(["list", "request", "remove"]),
						one_time: opt(
							bool({
								description:
									"Ask for a one-time value instead of a stored secret. Only meaningful with action request; defaults to false.",
							}),
						),
						name: opt(
							str({
								description:
									"Environment variable name for request and remove, uppercase letters, digits, and underscores",
							}),
						),
						description: opt(
							str({ description: "What the secret is for, shown in the list" }),
						),
						hosts: opt(
							arr(str(), {
								description:
									"Hosts the value may be substituted for, as a suggestion for the card",
							}),
						),
						substitution: opt(
							obj(
								{
									headers: opt(
										bool({
											description:
												"Substitute the placeholder in request headers; defaults to true",
										}),
									),
									query: opt(
										bool({
											description:
												"Substitute the placeholder in the URL query; defaults to false",
										}),
									),
									body: opt(
										bool({
											description:
												"Substitute the placeholder in the request body; defaults to false",
										}),
									),
								},
								{
									description:
										"Where the placeholder may be substituted; at least one location must be true",
								},
							),
						),
						placeholder: opt(
							str({
								description:
									"Suggested literal placeholder for the guest variable; defaults to $ACORND_<NAME>",
							}),
						),
						format: opt(
							str({
								description:
									"Free-form format hint shown to the user as a suggestion; never enforced",
							}),
						),
					}),
					execute: async (args, api) => {
						const conversationId = String(api.conversationId);
						if (args.action === "list") {
							const answer = await askForList(conversationId);
							return {
								output: [{ type: "text" as const, text: formatList(answer) }],
							};
						}
						if (args.name === undefined || !/^[A-Z][A-Z0-9_]*$/.test(args.name)) {
							log(`secret request refused: invalid name ${String(args.name)}`);
							return {
								output: [
									{
										type: "text" as const,
										text: "A secret needs a name that is an uppercase environment variable: A-Z, 0-9, and _.",
									},
								],
							};
						}
						// A nested call (`<call>/<key>`) is shown under the call the model made.
						const [toolCallId = ""] = api.callId.split("/");
						if (args.action === "remove") {
							return askToRemove(conversationId, toolCallId, args.name);
						}
						// Only an explicit object rides the frame: an omitted one lets control keep the
						// stored locations for an existing secret and default to headers for a new one.
						const substitution =
							args.substitution === undefined
								? undefined
								: normalizeSubstitution(args.substitution);
						const effective = substitution ?? DEFAULT_SUBSTITUTION;
						if (!effective.headers && !effective.query && !effective.body) {
							log(
								`secret request refused: no substitution locations for ${args.name}`,
							);
							return {
								output: [
									{
										type: "text" as const,
										text: "A secret needs at least one substitution location: headers, query, or body.",
									},
								],
							};
						}
						const oneTime = args.one_time === true;
						const answer = await askForSecret(conversationId, toolCallId, {
							remove: false,
							name: args.name,
							description: args.description ?? "",
							hosts: args.hosts ?? [],
							substitution,
							placeholder: args.placeholder ?? "",
							format: (args.format ?? "").trim(),
							oneTime,
						});
						return toolResult(answer, args.name);
					},
				}),
			],
		});
	}

	return { extension, answer: resolveSecretAnswer, answerList: resolveSecretList };
}
