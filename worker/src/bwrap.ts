import { connect, type Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	concatChunks,
	type ExecOptions,
	type ExecResult,
	type SandboxClient,
	type WriteSink,
} from "./sandbox.ts";
import type { DirEntry, FileStat } from "./files.ts";

/**
 * The bubblewrap engine: a sandbox that runs as one process per workspace, with this worker's
 * binary as its first process inside.
 *
 * Control writes one config per workspace to `ACORND_BWRAP_STATE` — the same file a person can
 * read — starts the sandbox, and the sandbox's supervisor answers on a Unix socket. A command
 * here is a request over that socket: the supervisor runs it inside the namespaces it already
 * holds, streams it back, and reaps what it leaves behind. That is why a daemon outlives the
 * command that started it, and why a command costs a fork instead of a sandbox.
 *
 * File operations go through the supervisor too. A path means what it means inside the
 * sandbox: the workspace is bound at its own path, and the private home is the root's, but
 * `/etc`, `/tmp`, and everything else are the image's, not the machine's. The host has no path
 * to the workspace through this engine, and a file tool must not invent one.
 *
 * See docs/adr/0023-bwrap-engine.md.
 */
export function engineName(): string {
	return "bwrap";
}

export async function openSandbox(
	name: string,
	workspace: string,
	wake?: () => Promise<void>,
): Promise<SandboxClient> {
	const state = process.env.ACORND_BWRAP_STATE;
	if (state === undefined || state === "") {
		throw new Error(
			"the bwrap engine's state folder is not set: control starts a workspace with ACORND_BWRAP_STATE",
		);
	}
	const path = join(state, `${name}.json`);
	const config = JSON.parse(await readFile(path, "utf8")) as BwrapConfig;
	if (config.engine !== "bwrap" || config.workspace !== workspace) {
		// A name that resolves to another workspace's config would run commands in the wrong
		// folder, which is the one mistake worth refusing loudly.
		throw new Error(`${path} is not the config for ${workspace}`);
	}
	return new SupervisorClient(config, "bwrap", wake);
}

/** What control resolved for one workspace: paths, the sandbox's socket, and its private home. */
export interface BwrapConfig {
	engine: string;
	workspace: string;
	image: string;
	/** How a command reaches the network, recorded for the person reading the file. */
	network: { mode: "off" | "pasta"; address?: string; gateway?: string };
	/**
	 * Whether this sandbox was made inside another bwrap workspace. A command here is inside
	 * that user namespace too, so an acornd it starts has to reuse it rather than ask for a
	 * third one inside it (ADR 0030, ADR 0038).
	 */
	nested?: boolean;
	/** The workspace's own unpacked image, bound as `/`. */
	rootfs?: string;
	/**
	 * Which shape the root has: a copy of the image, or an overlay over the shared base. In
	 * overlay mode `rootfs` is empty and the image is still the root, so the private home is the
	 * guest's `/root` in both shapes.
	 */
	rootMode?: string;
	/** The private home, where a toolchain installed by one command is found by the next. */
	home: string;
	/** The install folder, hidden when the machine's root is the root. */
	hidden: string;
	readOnly?: string[];
	/** The sandbox's supervisor: where it listens, for this worker. */
	socket: string;
	/**
	 * The workspace's secrets proxy, when it has one: the URL a command puts in HTTPS_PROXY, with
	 * the session credential in it, and the bundle a client has to trust. Absent means the
	 * workspace has no secrets, or its network is off and there is nothing to substitute.
	 */
	secretProxy?: { url: string; bundle: string };
}

const systemPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * What a command inherits from this process: the handful a shell needs to behave, and nothing else.
 *
 * This worker was started with acornd's own environment, and a command that inherits it inherits
 * whatever the gateway was holding — a provider key, a cloud token — with no vault involved. The
 * list is short on purpose: a caller that needs a variable passes it.
 */
const inheritedEnv = ["TERM", "LANG", "LC_ALL", "TZ"] as const;

/**
 * How often an attached worker tells its sandbox it is still here.
 *
 * The supervisor stops itself after a window with nothing running — thirty minutes by default,
 * and fed by the policy — which is the net under a gateway that died. It cannot tell that from a
 * worker that is attached and simply has nothing to run, so the worker says so. A conversation
 * idle for longer than the window keeps its shell, and the timer still reclaims a sandbox whose
 * worker and gateway are both gone.
 */
const KEEPALIVE_INTERVAL_MS = 5 * 60_000;

/**
 * How long a killed command is given to end before the client stops waiting. The supervisor ends
 * a killed run promptly, but an older one can be wedged on a process that left the run's group
 * and still holds its output, and a tool call must settle even then: an abort or a timeout is the
 * answer, not a turn that waits forever.
 */
const KILL_GRACE_MS = 3_000;

/**
 * What a command's PATH starts with. Tools a workspace installs itself land in its own home, so
 * the two folders every unprivileged installer uses come first — otherwise a toolchain that
 * survived one command would still not be found by the next one.
 */
function searchPath(home: string): string {
	return `${home}/.local/bin:${home}/.cargo/bin:${home}/.bun/bin:${systemPath}`;
}

/** Where the private home appears inside the sandbox. */
export function guestHome(config: BwrapConfig): string {
	// A root of its own — a copy or an overlay — makes `/` the image, and the private home is the
	// root's. Without one the sandbox sees the machine's root, and the home is at its real path.
	return config.rootfs !== undefined || config.rootMode === "overlay" ? "/root" : config.home;
}

/** One request's frames, as the supervisor speaks them. */
interface Event {
	type: "ready" | "started" | "chunk" | "exit" | "error" | "file";
	id?: string;
	stream?: "stdout" | "stderr";
	data?: string;
	code?: number;
	stopped?: string;
	error?: string;
	/** Base64, as Go encodes a []byte in JSON. */
	content?: string;
	missing?: boolean;
	entries?: { name: string; directory: boolean; size: number; mtimeMs: number }[];
	info?: { directory: boolean; size: number; mtimeMs: number };
}

/** The words of an unknown failure, for a message a person will read. */
function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The supervisor socket client: one request per command, streaming frames back. It is
 * engine-neutral — bwrap and youki both run the same supervisor as the sandbox's first process —
 * and the engine name only decides the client's `name`.
 */
export class SupervisorClient implements SandboxClient {
	readonly name: string;
	private readonly config: BwrapConfig;
	private readonly keepalive: ReturnType<typeof setInterval>;
	private readonly wake: (() => Promise<void>) | undefined;
	private nextID = 0;
	private nextFileID = 0;

	constructor(config: BwrapConfig, engine = "bwrap", wake?: () => Promise<void>) {
		this.config = config;
		this.name = `${engine}:${config.workspace}`;
		this.wake = wake;
		this.keepalive = setInterval(() => this.sendKeepalive(), KEEPALIVE_INTERVAL_MS);
		this.keepalive.unref?.();
		// One now, not in five minutes: the sandbox's timer starts when it is created, and a
		// worker that attaches to one already near its deadline should not wait to say so.
		this.sendKeepalive();
	}

	/**
	 * One keepalive, on a connection of its own. Silent on failure: a sandbox that is gone is the
	 * next command's to report, and a heartbeat that logged every stop would bury that error.
	 */
	private sendKeepalive(): void {
		const socket = connect(this.config.socket);
		const done = (): void => {
			socket.destroy();
		};
		socket.on("error", done);
		socket.once("connect", () => {
			socket.write(`${JSON.stringify({ type: "keepalive" })}\n`);
		});
		socket.once("data", done);
		const timer = setTimeout(done, 5000);
		timer.unref?.();
	}

	/**
	 * The environment a command sees: the handful of variables a shell needs, whatever the caller
	 * passed, the workspace's own home and path, and the proxy when the workspace has secrets.
	 * Nothing else — `clearEnv` is how a caller asks for even less. The supervisor starts a command
	 * with exactly this map and nothing of its own.
	 */
	private environment(options: ExecOptions): Record<string, string> {
		const env: Record<string, string> = {};
		if (options.clearEnv !== true) {
			for (const key of inheritedEnv) {
				const value = process.env[key];
				if (typeof value === "string") env[key] = value;
			}
		}
		if (this.config.nested === true) {
			// Where the sandbox is, not what the caller inherited: a command's children — an acornd a
			// tool starts — must reuse the namespace instead of asking for a third one. The caller's
			// own variables are applied below, so a test can state the other answer.
			env["ACORND_NESTED"] = "1";
		}
		// The value is not here and never will be: the command holds the placeholder and the proxy
		// swaps it for the host the secret names. Set first, so a caller that passes a name
		// explicitly still gets what it asked for.
		for (const [name, placeholder] of Object.entries(options.secrets ?? {})) {
			env[name] = placeholder;
		}
		for (const [key, value] of Object.entries(options.env ?? {})) env[key] = value;
		// The sandbox's own home, always: the machine's is not in the image, so an install there
		// would land nowhere and a `~` would mean a path the command cannot see. The search path
		// follows the same home, or it would name a host path the sandbox does not have.
		const home = guestHome(this.config);
		env["HOME"] = home;
		env["PATH"] = searchPath(home);
		const proxy = this.config.secretProxy;
		if (proxy !== undefined) {
			// Both schemes: a placeholder is replaced on a plain request too, because a request the
			// proxy can read is a request it can rewrite. NO_PROXY keeps the sandbox's own loopback
			// out of it — a dev server a command starts is not an API call.
			env["HTTPS_PROXY"] = proxy.url;
			env["HTTP_PROXY"] = proxy.url;
			env["NO_PROXY"] = "127.0.0.1,localhost,::1,0.0.0.0,10.0.2.15";
			// Node ignores the system bundle and reads its own list from here; everything else reads
			// the bundle at the path this names.
			env["NODE_EXTRA_CA_CERTS"] = proxy.bundle;
		}
		return env;
	}

	async exec(command: string | readonly string[], options: ExecOptions): Promise<ExecResult> {
		const argv = typeof command === "string" ? ["/bin/sh", "-c", command] : [...command];
		if (argv.length === 0) throw new Error("empty argv: no program to run");
		const request = {
			type: "run" as const,
			id: String(++this.nextID),
			argv,
			env: this.environment(options),
			dir: options.cwd ?? this.config.workspace,
		};
		const socket = await this.connect();
		try {
			return await this.pump(socket, request, options);
		} finally {
			socket.destroy();
		}
	}

	/** One connection per request: connecting to a Unix socket costs less than a millisecond. */
	private async connect(): Promise<Socket> {
		try {
			return await this.dial();
		} catch (error) {
			if (this.wake === undefined) throw error;
			// The sandbox stopped under this worker — its idle timer, a host that went to sleep,
			// or a gateway that restarted. Control owns the start (ADR 0037), so ask it, then
			// attach once, never start anything from here.
			try {
				await this.wake();
			} catch (wakeError) {
				throw new Error(
					`the sandbox at ${this.config.socket} is not answering (${message(error)}): ${message(wakeError)}`,
				);
			}
			return await this.dial();
		}
	}

	private dial(): Promise<Socket> {
		return new Promise((resolve, reject) => {
			const socket = connect(this.config.socket);
			const failed = (error: Error): void => {
				reject(
					new Error(
						`the sandbox at ${this.config.socket} is not answering (${error.message}): the sandbox is stopped, and restarting acornd starts it again`,
					),
				);
			};
			socket.once("error", failed);
			socket.once("connect", () => {
				socket.removeListener("error", failed);
				socket.on("error", () => {
					// A broken connection ends the command; the exit or the close below reports it.
				});
				resolve(socket);
			});
		});
	}

	/**
	 * Sends the request and reads its frames until it exits. A kill is a request of its own, sent
	 * on the same connection, so a command that outlives the abort is not left running.
	 */
	private pump(
		socket: Socket,
		request: {
			type: "run";
			id: string;
			argv: readonly string[];
			env: Record<string, string>;
			dir: string;
		},
		options: ExecOptions,
	): Promise<ExecResult> {
		const stdout: Uint8Array[] = [];
		const stderr: Uint8Array[] = [];

		return new Promise<ExecResult>((resolve, reject) => {
			let buffered = "";
			let stopped: "aborted" | "timeout" | undefined;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let grace: ReturnType<typeof setTimeout> | undefined;
			const done = (code: number): ExecResult => ({
				code,
				stdout: concatChunks(stdout),
				stderr: concatChunks(stderr),
			});
			const finish = (outcome: ExecResult | Error): void => {
				if (timer !== undefined) clearTimeout(timer);
				if (grace !== undefined) clearTimeout(grace);
				options.signal?.removeEventListener("abort", abort);
				if (outcome instanceof Error) reject(outcome);
				else resolve({ ...outcome, ...(stopped === undefined ? {} : { stopped }) });
			};
			const kill = (reason: "aborted" | "timeout"): void => {
				if (stopped !== undefined) return;
				stopped = reason;
				socket.write(`${JSON.stringify({ type: "kill", id: request.id })}\n`);
				// The supervisor is expected to end the run at once. It cannot when a process that
				// left the run's group still holds the output pipe, and an older supervisor never
				// will; the turn must not wait on either.
				grace = setTimeout(() => finish(done(143)), KILL_GRACE_MS);
				grace.unref?.();
			};
			const abort = (): void => kill("aborted");

			if (options.signal?.aborted === true) {
				// Nothing was sent, so there is nothing to kill: settle as the abort it is.
				stopped = "aborted";
				finish(done(143));
				return;
			}
			options.signal?.addEventListener("abort", abort, { once: true });
			if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
				timer = setTimeout(() => kill("timeout"), options.timeoutMs);
			}
			socket.write(`${JSON.stringify(request)}\n`);
			socket.on("data", (chunk: Buffer) => {
				buffered += chunk.toString("utf8");
				let newline = buffered.indexOf("\n");
				while (newline >= 0) {
					const line = buffered.slice(0, newline);
					buffered = buffered.slice(newline + 1);
					newline = buffered.indexOf("\n");
					if (line.trim() === "") continue;
					let event: Event;
					try {
						event = JSON.parse(line) as Event;
					} catch {
						continue;
					}
					if (event.id !== undefined && event.id !== request.id) continue;
					if (event.type === "chunk") {
						const data = new Uint8Array(Buffer.from(event.data ?? "", "base64"));
						if (event.stream === "stderr") stderr.push(data);
						else stdout.push(data);
						options.onChunk?.({ stream: event.stream ?? "stdout", data });
					} else if (event.type === "error") {
						// The supervisor could not start the program: that is a spawn failure, which
						// is what the host engine reports as a thrown error.
						finish(new Error(event.error ?? "the sandbox could not start the command"));
					} else if (event.type === "exit") {
						finish({
							code: stopped === undefined ? (event.code ?? 0) : 143,
							stdout: concatChunks(stdout),
							stderr: concatChunks(stderr),
						});
					}
				}
			});
			socket.on("close", () => {
				finish(
					new Error(
						"the sandbox closed the connection before the command finished: it may have been stopped",
					),
				);
			});
			socket.on("error", (error: Error) => finish(error));
		});
	}

	// -- files ------------------------------------------------------------------------

	/** One file request, one answer. It uses the same socket protocol as a command. */
	private async fileRequest(
		request: Record<string, unknown> & { type: string; id: string },
	): Promise<Event> {
		const socket = await this.connect();
		try {
			socket.write(`${JSON.stringify(request)}\n`);
			const event = await this.frame(socket);
			if (event.type === "error") {
				throw new Error(event.error ?? "the sandbox could not answer the file request");
			}
			if (event.type !== "file") {
				throw new Error(`the sandbox answered a file request with ${event.type}`);
			}
			return event;
		} finally {
			socket.destroy();
		}
	}

	/** Read one frame. A supervisor that accepts but never answers is bounded, not trusted. */
	private frame(socket: Socket): Promise<Event> {
		return new Promise((resolve, reject) => {
			let buffered = "";
			let settled = false;
			const timer = setTimeout(
				() => settle(new Error("the sandbox did not answer the file request")),
				10_000,
			);
			timer.unref?.();
			const settle = (outcome: Event | Error): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				socket.off("data", onData);
				socket.off("error", onError);
				socket.off("close", onClose);
				if (outcome instanceof Error) reject(outcome);
				else resolve(outcome);
			};
			const onData = (chunk: Buffer): void => {
				buffered += chunk.toString("utf8");
				let newline = buffered.indexOf("\n");
				while (newline >= 0) {
					const line = buffered.slice(0, newline).trim();
					buffered = buffered.slice(newline + 1);
					newline = buffered.indexOf("\n");
					if (line === "") continue;
					try {
						settle(JSON.parse(line) as Event);
					} catch {
						settle(new Error("the sandbox sent a frame that is not JSON"));
					}
					return;
				}
			};
			const onError = (error: Error): void => settle(error);
			const onClose = (): void =>
				settle(new Error("the sandbox closed the connection before it answered"));
			socket.on("data", onData);
			socket.once("error", onError);
			socket.once("close", onClose);
		});
	}

	private fileID(): string {
		return `f${++this.nextFileID}`;
	}

	async read(path: string): Promise<string | null> {
		const event = await this.fileRequest({ type: "read", id: this.fileID(), path });
		if (event.missing === true) return null;
		return Buffer.from(event.content ?? "", "base64").toString("utf8");
	}

	async readBytes(path: string): Promise<Uint8Array> {
		const event = await this.fileRequest({ type: "read", id: this.fileID(), path });
		if (event.missing === true) throw new Error(`No such file or directory: ${path}`);
		return new Uint8Array(Buffer.from(event.content ?? "", "base64"));
	}

	async list(path: string): Promise<DirEntry[]> {
		const event = await this.fileRequest({ type: "list", id: this.fileID(), path });
		return (event.entries ?? []).map((entry) => ({
			name: entry.name,
			directory: entry.directory,
			size: entry.size,
			mtimeMs: entry.mtimeMs,
		}));
	}

	async stat(path: string): Promise<FileStat | null> {
		const event = await this.fileRequest({ type: "stat", id: this.fileID(), path });
		if (event.missing === true || event.info === undefined) return null;
		return {
			directory: event.info.directory,
			size: event.info.size,
			mtimeMs: event.info.mtimeMs,
		};
	}

	async write(path: string, content: string | Uint8Array): Promise<void> {
		await this.writeChunk(path, content, false);
	}

	async writeStream(path: string): Promise<WriteSink> {
		let first = true;
		return {
			write: async (data: string | Uint8Array): Promise<void> => {
				await this.writeChunk(path, data, !first);
				first = false;
			},
			close: async (): Promise<void> => {},
		};
	}

	private async writeChunk(
		path: string,
		content: string | Uint8Array,
		append: boolean,
	): Promise<void> {
		const bytes =
			typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
		await this.fileRequest({
			type: "write",
			id: this.fileID(),
			path,
			content: bytes.toString("base64"),
			...(append ? { append: true } : {}),
		});
	}

	async mkdir(path: string): Promise<void> {
		await this.fileRequest({ type: "mkdir", id: this.fileID(), path });
	}

	async remove(path: string, options: { recursive?: boolean; force?: boolean }): Promise<void> {
		await this.fileRequest({
			type: "remove",
			id: this.fileID(),
			path,
			...(options.recursive === true ? { recursive: true } : {}),
			...(options.force === true ? { force: true } : {}),
		});
	}

	async rename(from: string, to: string): Promise<void> {
		await this.fileRequest({ type: "rename", id: this.fileID(), path: from, to });
	}
}
