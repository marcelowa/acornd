/**
 * The command table, driven in-process: `createWorker` with memory storage, a refused sandbox,
 * a fixed clock, and a writer that keeps every frame. `protocol.test.ts` drives the same table
 * through a real process; this is where a handler can be tested without one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MemoryStorage } from "@earendil-works/pi-durable";
import type { Frame } from "../src/protocol.ts";
import { refusedSandbox } from "../src/sandbox.ts";
import { createWorker } from "../src/worker.ts";
import { cleanupScratch, tempDir, write } from "./scratch.ts";

const NOW = 1_800_000_000_000;

/** A worker driven by lines: a call answers with its response, and `wait` finds any other frame. */
interface Driven {
	exited: Promise<void>;
	call<T = unknown>(command: Record<string, unknown>): Promise<T>;
	wait(predicate: (frame: Frame) => boolean, timeout?: number): Promise<Frame>;
}

/** `beforeWrite` sees each frame before it is kept, and may throw to stand in for a broken writer. */
async function start(beforeWrite: (frame: Frame) => void = () => undefined): Promise<Driven> {
	const home = await tempDir("acornd-worker-");
	const workspace = join(home, "workspace");
	const script = join(home, "script.json");
	await write(
		script,
		JSON.stringify({
			// Slow enough that a turn is still running while a test acts on it.
			tokensPerSecond: 20,
			rules: [
				{
					match: "keep going",
					reply: "a slow answer that goes on and on and on and on and finally says FINISHED",
				},
				{ match: "then this", reply: "FOLLOWED UP" },
				{
					match: "work first",
					tools: [{ name: "bash", args: { command: "true" } }],
					reply: "WORK DONE",
				},
				{ match: "hello", reply: "HI THERE" },
				{ match: "blip", reply: "x" },
				{
					match: "list secrets",
					tools: [{ name: "secret", args: { action: "list" } }],
					reply: "LIST HANDLED",
				},
				{
					match: "need a secret",
					tools: [{ name: "secret", args: { action: "request", name: "API_TOKEN" } }],
					reply: "SECRET HANDLED",
				},
				{
					match: "need shaped secret",
					tools: [
						{
							name: "secret",
							args: {
								action: "request",
								name: "FORM_ID",
								description: "the customer id",
								hosts: ["forms.example.com"],
								substitution: { query: true },
								placeholder: "123456789",
								format: "9-digit ID number",
							},
						},
					],
					reply: "SHAPED SECRET HANDLED",
				},
				{
					match: "need empty secret",
					tools: [
						{
							name: "secret",
							args: {
								action: "request",
								name: "EMPTY_TOKEN",
								substitution: { headers: false, query: false, body: false },
							},
						},
					],
					reply: "EMPTY SECRET REFUSED",
				},
				{
					match: "need a queued secret",
					tools: [{ name: "secret", args: { action: "request", name: "QUEUE_TOKEN" } }],
					// The tool terminates the round on a queued answer; this reply must never be reached.
					reply: "QUEUED SECRET SHOULD NOT REPLY",
				},
				{
					match: "need a one-time secret",
					tools: [
						{
							name: "secret",
							args: { action: "request", name: "ONE_TIME_TOKEN", one_time: true },
						},
					],
					reply: "ONE TIME SECRET SHOULD NOT REPLY",
				},
			],
		}),
	);
	const frames: Frame[] = [];
	const waiters: { predicate: (frame: Frame) => boolean; resolve: (frame: Frame) => void }[] = [];
	let exit = (): void => undefined;
	const exited = new Promise<void>((resolve) => {
		exit = resolve;
	});
	const created = await createWorker(
		{
			workspace,
			home,
			credentials: join(home, "credentials.json"),
			secrets: [],
			devScript: script,
		},
		{
			openStorage: async () => new MemoryStorage(),
			openSandbox: async () => refusedSandbox("no sandbox in this test"),
			write: (frame) => {
				beforeWrite(frame);
				const index = waiters.findIndex((waiter) => waiter.predicate(frame));
				if (index >= 0) waiters.splice(index, 1)[0]?.resolve(frame);
				else frames.push(frame);
			},
			now: () => NOW,
			exit,
		},
	);
	await created.start();

	const wait = (predicate: (frame: Frame) => boolean, timeout = 15_000): Promise<Frame> => {
		const existing = frames.findIndex(predicate);
		if (existing >= 0) return Promise.resolve(frames.splice(existing, 1)[0]!);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("timed out waiting for a frame")),
				timeout,
			);
			waiters.push({
				predicate,
				resolve: (frame) => {
					clearTimeout(timer);
					resolve(frame);
				},
			});
		});
	};
	let next = 0;
	const call = async <T>(command: Record<string, unknown>): Promise<T> => {
		const id = `t${++next}`;
		const answered = wait((frame) => frame.type === "response" && frame.id === id);
		created.receive(JSON.stringify({ id, ...command }));
		const frame = await answered;
		if (frame.type === "response" && !frame.ok) throw new Error(frame.error);
		return (frame as { data?: unknown }).data as T;
	};
	return { exited, call, wait };
}

/** A conversation opened on the scripted model, with its view attached. */
async function opened(worker: Driven): Promise<string> {
	const { conversationId } = await worker.call<{ conversationId: string }>({ type: "create" });
	await worker.call({
		type: "open",
		conversationId,
		agent: { provider: "faux", modelId: "faux-1" },
	});
	await worker.call({ type: "attach", conversationId });
	return conversationId;
}

function submission(worker: Driven, conversationId: string, submissionId: string): Promise<Frame> {
	return worker.wait(
		(frame) =>
			frame.type === "submission" &&
			frame.conversationId === conversationId &&
			frame.submissionId === submissionId,
	);
}

/** The inbox items a view frame carries, with ids stringified the way the wire names them. */
function inboxItems(frame: Frame): { id: string; mode: string }[] {
	if (frame.type !== "view") return [];
	const value = frame.value as
		| { docs?: { "pi.inbox"?: { items?: unknown[] } } | undefined }
		| undefined;
	const items = value?.docs?.["pi.inbox"]?.items;
	if (!Array.isArray(items)) return [];
	const found: { id: string; mode: string }[] = [];
	for (const item of items) {
		if (typeof item !== "object" || item === null) continue;
		const fields = item as { id?: unknown; mode?: unknown };
		if (
			(typeof fields.id === "string" || typeof fields.id === "number") &&
			typeof fields.mode === "string"
		) {
			found.push({ id: String(fields.id), mode: fields.mode });
		}
	}
	return found;
}

/** The transcript of the newest view that says `until`. */
async function transcript(worker: Driven, conversationId: string, until: string): Promise<string> {
	const frame = await worker.wait(
		(candidate) =>
			candidate.type === "view" &&
			candidate.conversationId === conversationId &&
			JSON.stringify(candidate.value).includes(until),
	);
	return JSON.stringify((frame as { value: unknown }).value);
}

/** The message a call failed with; a call that succeeded fails the test. */
async function failure(call: Promise<unknown>): Promise<string> {
	return await call.then(
		() => {
			throw new Error("the call succeeded");
		},
		(error: Error) => error.message,
	);
}

let worker: Driven;

beforeAll(async () => {
	worker = await start();
});

afterAll(cleanupScratch);

describe("createWorker", () => {
	test("describe names the workspace and the scripted provider", async () => {
		const described = await worker.call<{
			workdir: string;
			providers: { id: string; authenticated: boolean }[];
		}>({ type: "describe" });
		expect(described.workdir.endsWith("workspace")).toBe(true);
		expect(described.providers.some((p) => p.id === "faux" && p.authenticated)).toBe(true);
	});

	test("open applies the agent and answers what it resolved to", async () => {
		const { conversationId } = await worker.call<{ conversationId: string }>({
			type: "create",
		});
		const answer = await worker.call<{
			conversationId: string;
			model: { provider: string; modelId: string };
		}>({
			type: "open",
			conversationId,
			agent: { provider: "faux", modelId: "faux-1" },
		});
		expect(answer.conversationId).toBe(conversationId);
		expect(answer.model).toEqual({ provider: "faux", modelId: "faux-1" });
	});

	test("an unknown command is an error response", async () => {
		for (const type of ["not-a-command", "constructor"]) {
			expect(await failure(worker.call({ type }))).toContain("unsupported command");
		}
	});

	test("legacy and paged attachments on one conversation both receive frames", async () => {
		const conversationId = await opened(worker);
		await worker.call({ type: "attach", conversationId, pages: true });
		const { submissionId } = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "hello",
		});
		await submission(worker, conversationId, submissionId);
		for (const pages of [false, true]) {
			const frame = await worker.wait(
				(candidate) =>
					candidate.type === "view" &&
					candidate.conversationId === conversationId &&
					(candidate.pages === true) === pages &&
					JSON.stringify(candidate.value).includes("HI THERE"),
			);
			if (frame.type !== "view") throw new Error("expected a view frame");
		}
		await worker.call({ type: "detach", conversationId, pages: true });
		await worker.call({ type: "detach", conversationId });
	});

	test("a live paged view keeps at most 100 entries and drops back to 50", async () => {
		const { conversationId } = await worker.call<{ conversationId: string }>({
			type: "create",
		});
		await worker.call({
			type: "open",
			conversationId,
			agent: { provider: "faux", modelId: "faux-1" },
		});
		await worker.call({ type: "attach", conversationId, pages: true });
		const turns = 60;
		for (let i = 0; i < turns; i++) {
			const { submissionId } = await worker.call<{ submissionId: string }>({
				type: "prompt",
				conversationId,
				text: `blip ${i}`,
			});
			await worker.wait(
				(frame) => frame.type === "submission" && frame.submissionId === submissionId,
				60_000,
			);
		}
		const frame = await worker.wait(
			(candidate) =>
				candidate.type === "view" &&
				candidate.conversationId === conversationId &&
				candidate.pages === true &&
				JSON.stringify(candidate.value).includes(`blip ${turns - 1}`),
			60_000,
		);
		if (frame.type !== "view") throw new Error("expected a view frame");
		const value = frame.value as { entries: { id: number }[]; before?: number };
		expect(value.entries.length).toBeLessThanOrEqual(100);
		expect(value.entries.length).toBeGreaterThanOrEqual(50);
		expect(typeof value.before).toBe("number");
		let total = 0;
		let before: string | undefined;
		for (;;) {
			const page = await worker.call<{
				entries: { id: number }[];
				next?: string;
				hasMore: boolean;
			}>({
				type: "entries",
				conversationId,
				...(before === undefined ? {} : { before }),
				limit: 100,
			});
			total += page.entries.length;
			if (!page.hasMore) break;
			before = page.next;
		}
		expect(total).toBeGreaterThan(100);
		expect(value.entries.length).toBeLessThan(total);
		await worker.call({ type: "detach", conversationId, pages: true });
	}, 90_000);

	test("a prompt while busy steers into the running turn", async () => {
		const conversationId = await opened(worker);
		const first = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "work first",
		});
		const steered = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "hello",
			whenBusy: "steer",
		});
		await submission(worker, conversationId, first.submissionId);
		await submission(worker, conversationId, steered.submissionId);
		const text = await transcript(worker, conversationId, "HI THERE");
		// The steer lands at the tool boundary, so the run answers it instead of its own reply.
		expect(text.indexOf("toolResult")).toBeLessThan(text.indexOf('"hello"'));
		expect(text).not.toContain("WORK DONE");
	});

	test("a prompt while busy follows up after the running turn", async () => {
		const conversationId = await opened(worker);
		const first = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "work first",
		});
		const followed = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "then this",
			whenBusy: "followUp",
		});
		await submission(worker, conversationId, first.submissionId);
		await submission(worker, conversationId, followed.submissionId);
		const text = await transcript(worker, conversationId, "FOLLOWED UP");
		// A follow-up waits for the run to finish its own reply.
		expect(text.indexOf("WORK DONE")).toBeLessThan(text.indexOf('"then this"'));
	});

	test("a prompt while busy can be rejected", async () => {
		const conversationId = await opened(worker);
		const first = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "keep going",
		});
		const refused = worker.call({
			type: "prompt",
			conversationId,
			text: "hello",
			whenBusy: "reject",
		});
		expect(await failure(refused)).toContain("busy");
		await submission(worker, conversationId, first.submissionId);
	});

	test("abort stops the run and names who stopped it", async () => {
		const conversationId = await opened(worker);
		await worker.call({ type: "prompt", conversationId, text: "keep going" });
		await transcript(worker, conversationId, "slow answer");
		await worker.call({
			type: "abort",
			conversationId,
			author: { email: "ana@example.com", name: "Ana Silva" },
		});
		const text = await transcript(worker, conversationId, "ana@example.com");
		expect(text).not.toContain("FINISHED");
	});

	test("withdraw cancels queued follow-up and steer input but leaves placed input alone", async () => {
		for (const whenBusy of ["followUp", "steer"] as const) {
			const conversationId = await opened(worker);
			const running = await worker.call<{ submissionId: string }>({
				type: "prompt",
				conversationId,
				text: "keep going",
			});
			// A placed, running input is reported rather than withdrawn.
			expect(
				await worker.call<{ status: string }>({
					type: "withdraw",
					conversationId,
					submissionId: running.submissionId,
				}),
			).toEqual({ status: "already_placed" });

			const queued = await worker.call<{ submissionId: string }>({
				type: "prompt",
				conversationId,
				text: "then this",
				whenBusy,
			});
			const admitted = await worker.wait(
				(frame) =>
					frame.type === "view" &&
					frame.conversationId === conversationId &&
					inboxItems(frame).some(
						(item) => item.id === queued.submissionId && item.mode === whenBusy,
					),
			);
			if (admitted.type !== "view") throw new Error("expected a view frame");

			expect(
				await worker.call<{ status: string }>({
					type: "withdraw",
					conversationId,
					submissionId: queued.submissionId,
				}),
			).toEqual({ status: "aborted" });
			const settled = await submission(worker, conversationId, queued.submissionId);
			expect(settled.type === "submission" ? settled.status : "").toBe("unanswered");
			const removed = await worker.wait(
				(frame) =>
					frame.type === "view" &&
					frame.conversationId === conversationId &&
					frame.seq > admitted.seq &&
					!inboxItems(frame).some((item) => item.id === queued.submissionId),
			);
			expect(removed.type).toBe("view");
			expect(
				await worker.call<{ status: string }>({
					type: "withdraw",
					conversationId,
					submissionId: queued.submissionId,
				}),
			).toEqual({ status: "settled" });
			expect(
				await worker.call<{ status: string }>({
					type: "withdraw",
					conversationId,
					submissionId: String(Number(queued.submissionId) + 100_000),
				}),
			).toEqual({ status: "not_found" });

			await worker.call({ type: "abort", conversationId });
			await submission(worker, conversationId, running.submissionId);
		}
	});

	test("withdraw leaves a queued write in the inbox and refuses a malformed id", async () => {
		const conversationId = await opened(worker);
		const running = await worker.call<{ submissionId: string }>({
			type: "prompt",
			conversationId,
			text: "keep going",
		});
		await worker.call({ type: "reset", conversationId });
		const withWrite = await worker.wait(
			(frame) =>
				frame.type === "view" &&
				frame.conversationId === conversationId &&
				inboxItems(frame).some((item) => item.mode === "write"),
		);
		if (withWrite.type !== "view") throw new Error("expected a view frame");
		const write = inboxItems(withWrite).find((item) => item.mode === "write");
		if (write === undefined) throw new Error("expected a queued write");

		expect(
			await worker.call<{ status: string }>({
				type: "withdraw",
				conversationId,
				submissionId: write.id,
			}),
		).toEqual({ status: "not_found" });
		// A fresh attach sends the current view, proving the write is still in the inbox.
		await worker.call({ type: "attach", conversationId });
		const still = await worker.wait(
			(frame) =>
				frame.type === "view" &&
				frame.conversationId === conversationId &&
				frame.seq > withWrite.seq &&
				inboxItems(frame).some((item) => item.id === write.id && item.mode === "write"),
		);
		expect(still.type).toBe("view");

		expect(
			await failure(
				worker.call({ type: "withdraw", conversationId, submissionId: "not-an-id" }),
			),
		).toContain("submissionId");
		expect(await failure(worker.call({ type: "withdraw", conversationId }))).toContain(
			"submissionId",
		);
		await worker.call({ type: "abort", conversationId });
		await submission(worker, conversationId, running.submissionId);
	});

	test("a writer that fails on the answer still sends an error for that id", async () => {
		// Its own worker: this writer throws once, on the first ok response.
		let failed = false;
		const own = await start((frame) => {
			if (!failed && frame.type === "response" && frame.ok) {
				failed = true;
				throw new Error("the writer failed");
			}
		});
		expect(await failure(own.call({ type: "describe" }))).toBe("the writer failed");
	});

	test("a login that reaches a prompt sends an auth frame and finishes on the answer", async () => {
		const own = await start();
		const authId = "login-1";
		const prompt = own.wait((frame) => frame.type === "auth" && frame.event.kind === "prompt");
		const finished = own.call({
			type: "login",
			providerId: "anthropic",
			authType: "api_key",
			authId,
		});
		const frame = await prompt;
		if (frame.type !== "auth" || frame.event.kind !== "prompt") throw new Error("not a prompt");
		expect(frame.authId).toBe(authId);
		const done = own.wait(
			(candidate) => candidate.type === "auth" && candidate.event.kind === "done",
		);
		await own.call({
			type: "auth_answer",
			authId,
			promptId: frame.event.promptId,
			value: "sk-test",
		});
		expect(await finished).toEqual({ providerId: "anthropic" });
		await done;
	});

	test("a tool that asks for a secret sends a secret_request and continues on the answer", async () => {
		const own = await start();
		const conversationId = await opened(own);
		const asked = own.wait((frame) => frame.type === "secret_request");
		await own.call({ type: "prompt", conversationId, text: "need a secret" });
		const request = await asked;
		if (request.type !== "secret_request") throw new Error("not a secret request");
		expect(request.name).toBe("API_TOKEN");
		expect(request.conversationId).toBe(conversationId);
		// The call that asked, which is where the transcript shows the card.
		expect(request.toolCallId).toBeString();
		expect(request.toolCallId).not.toBe("");
		// Omitted in the tool call, so control resolves the stored or default locations.
		expect(request.substitution).toBeUndefined();
		expect(request.placeholder).toBeUndefined();
		expect(request.format).toBeUndefined();
		await own.call({
			type: "secret_answer",
			secretRequestId: request.id,
			secretScope: "workspace",
		});
		await transcript(own, conversationId, "Saved to this workspace.");
	});

	test("a shaped secret request carries its fields and the answer reports the final saved state", async () => {
		for (const kind of ["worker", "sandbox"] as const) {
			const own = await start();
			const conversationId = await opened(own);
			const asked = own.wait((frame) => frame.type === "secret_request");
			await own.call({ type: "prompt", conversationId, text: "need shaped secret" });
			const request = await asked;
			if (request.type !== "secret_request") throw new Error("not a secret request");
			expect(request.name).toBe("FORM_ID");
			expect(request.description).toBe("the customer id");
			expect(request.hosts).toEqual(["forms.example.com"]);
			expect(request.substitution).toEqual({ headers: true, query: true, body: false });
			expect(request.placeholder).toBe("123456789");
			expect(request.format).toBe("9-digit ID number");

			await own.call({
				type: "secret_answer",
				secretRequestId: request.id,
				secretScope: "workspace",
				restartRequired: true,
				restartKind: kind,
				substitution: { headers: true, query: false, body: true },
				placeholder: "987654321",
				format: "override hint",
			});
			const saved = `Saved to this workspace (substitutes in headers, body; placeholder 987654321; format override hint). Stop here; the ${kind} will restart and I will continue automatically.`;
			const text = await transcript(own, conversationId, "SHAPED SECRET HANDLED");
			expect(text).toContain(saved);
			expect(text).not.toContain("recreate");
		}
	}, 30_000);

	test("a cancellation or refusal answer reports the reason with no saved or restart text", async () => {
		const own = await start();
		const conversationId = await opened(own);
		const asked = own.wait((frame) => frame.type === "secret_request");
		await own.call({ type: "prompt", conversationId, text: "need a secret" });
		const request = await asked;
		if (request.type !== "secret_request") throw new Error("not a secret request");
		const reason =
			"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";
		await own.call({
			type: "secret_answer",
			secretRequestId: request.id,
			cancelled: true,
			reason,
		});
		const text = await transcript(own, conversationId, `Not set: ${reason}`);
		expect(text).toContain(`Not set: ${reason}`);
		expect(text).not.toContain("Saved to this workspace");
		expect(text).not.toContain("will restart");
		expect(text).not.toContain("recreate");
	});

	test("a queued answer stops the tool with no live outcome, and the run ends without a reply", async () => {
		const own = await start();
		const conversationId = await opened(own);
		const asked = own.wait((frame) => frame.type === "secret_request");
		await own.call({ type: "prompt", conversationId, text: "need a queued secret" });
		const request = await asked;
		if (request.type !== "secret_request") throw new Error("not a secret request");
		expect(request.name).toBe("QUEUE_TOKEN");
		expect(request.action).toBeUndefined();
		expect(request.oneTime).toBeUndefined();
		await own.call({
			type: "secret_answer",
			secretRequestId: request.id,
			queued: true,
		});
		const text = await transcript(own, conversationId, "Queued QUEUE_TOKEN for the user.");
		expect(text).toContain(
			"Queued QUEUE_TOKEN for the user. Stop here; I will continue automatically when it is answered.",
		);
		expect(text).not.toContain("Saved");
		expect(text).not.toContain("QUEUED SECRET SHOULD NOT REPLY");
	});

	test("a queued one-time request carries oneTime on the frame and its queued answer names it without a placeholder", async () => {
		const own = await start();
		const conversationId = await opened(own);
		const asked = own.wait((frame) => frame.type === "secret_request");
		await own.call({ type: "prompt", conversationId, text: "need a one-time secret" });
		const request = await asked;
		if (request.type !== "secret_request") throw new Error("not a secret request");
		expect(request.name).toBe("ONE_TIME_TOKEN");
		expect(request.oneTime).toBe(true);
		await own.call({
			type: "secret_answer",
			secretRequestId: request.id,
			queued: true,
			oneTime: true,
		});
		const text = await transcript(
			own,
			conversationId,
			"Queued the one-time request for ONE_TIME_TOKEN",
		);
		expect(text).toContain(
			"Queued the one-time request for ONE_TIME_TOKEN for the user. Stop here; I will continue automatically when it is answered.",
		);
		expect(text).not.toContain("Saved");
		expect(text).not.toContain("restart");
		expect(text).not.toContain("ONE TIME SECRET SHOULD NOT REPLY");
	});

	test("an all-off substitution is refused as a tool result without emitting a request frame", async () => {
		const seen: Frame[] = [];
		const own = await start((frame) => seen.push(frame));
		const conversationId = await opened(own);
		await own.call({ type: "prompt", conversationId, text: "need empty secret" });
		const text = await transcript(own, conversationId, "at least one substitution location");
		expect(text).toContain(
			"A secret needs at least one substitution location: headers, query, or body.",
		);
		expect(text).not.toContain("Saved to this workspace");
		expect(seen.some((frame) => frame.type === "secret_request")).toBe(false);
	});

	test("a tool that lists secrets sends a secret_list and reports the answer", async () => {
		const own = await start();
		const conversationId = await opened(own);
		const asked = own.wait((frame) => frame.type === "secret_list");
		await own.call({ type: "prompt", conversationId, text: "list secrets" });
		const request = await asked;
		if (request.type !== "secret_list") throw new Error("not a secret list");
		expect(request.conversationId).toBe(conversationId);
		await own.call({
			type: "secret_list_answer",
			secretRequestId: request.id,
			secrets: [
				{
					name: "API_TOKEN",
					description: "the billing API",
					hosts: ["api.example.com"],
					delivery: "substitute",
					substitution: { headers: true, query: true, body: false },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
			],
		});
		const text = await transcript(own, conversationId, "API_TOKEN: the billing API");
		expect(text).toContain("substitutes in headers, query");
		expect(text).toContain("placeholder 123456789");
		expect(text).toContain("9-digit ID number");
	});

	test("shutdown answers, closes the harness, and exits", async () => {
		// Its own worker: the rest of this file shares one.
		const own = await start();
		const answered = await own.call({ type: "shutdown" });
		expect(answered).toBeUndefined();
		await own.exited;
	});
});
