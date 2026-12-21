import { expect, test } from "bun:test";
import { SandboxNotRunningError, SandboxReplacedError, type SandboxStatus } from "microsandbox";
import {
	ENGINE_VERSION,
	MicrosandboxClient,
	checkEngineVersion,
	isStoppedError,
	type MicrosandboxHandle,
} from "../src/microsandbox.ts";

/**
 * Wake-on-demand: the engine stops idle sandboxes on its own (30m) while the gateway
 * keeps a watched workspace's worker alive past that, so a worker whose session died
 * under it is the normal state after half an hour of quiet. The client wakes the
 * sandbox and retries once; a stopped sandbox is never reported as missing files
 * (issue #58). The fakes below stand in for the SDK's sandbox resource, which the
 * unit tier cannot boot — the real boot-and-wake runs in `sandbox.integration.test.ts`.
 */

function stoppedError(): Error {
	return new SandboxNotRunningError(
		'sandbox "acornd-fake-0000" has no agent endpoint (is it running?)',
	);
}

function missingFileError(operation: string): Error {
	return new Error(`sandbox fs error: ${operation}: No such file or directory (os error 2)`);
}

interface FakeFs {
	readToString(path: string): Promise<string>;
	read(path: string): Promise<Uint8Array>;
	write(path: string, content: string | Uint8Array): Promise<void>;
	writeStream(
		path: string,
	): Promise<{ write: (data: unknown) => Promise<void>; close: () => Promise<void> }>;
	list(path: string): Promise<{ path: string; kind: string; size: number; modified?: Date }[]>;
	stat(path: string): Promise<{ kind: string; size: number; modified?: Date }>;
	mkdir(path: string): Promise<void>;
	remove(path: string): Promise<void>;
	removeDir(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
}

type ExecStreamWith = (
	program: string,
	configure: (builder: unknown) => unknown,
) => Promise<{ kill: () => Promise<void>; [Symbol.asyncIterator]: () => AsyncIterator<unknown> }>;

/** A sandbox resource whose status, wake and guest operations tests can drive. */
function fakeSandbox(options: {
	fs: () => FakeFs;
	status?: () => Promise<SandboxStatus>;
	ping?: () => Promise<void>;
	ensureRunning?: () => Promise<void>;
	execStreamWith?: ExecStreamWith;
}): MicrosandboxHandle {
	return {
		status: options.status ?? (async (): Promise<SandboxStatus> => "running"),
		ping: options.ping ?? (async () => {}),
		ensureRunning: options.ensureRunning ?? (async () => {}),
		fs: options.fs,
		execStreamWith:
			options.execStreamWith ??
			(() => {
				throw new Error("not used by these tests");
			}),
	} as unknown as MicrosandboxHandle;
}

/** An exec handle yielding canned events, with a kill that records it was called. */
function fakeExecHandle(events: { kind: string; code?: number; data?: Uint8Array }[]): {
	handle: { kill: () => Promise<void>; [Symbol.asyncIterator]: () => AsyncIterator<unknown> };
	killed: () => boolean;
} {
	let killed = false;
	const handle = {
		kill: async () => {
			killed = true;
		},
		async *[Symbol.asyncIterator]() {
			for (const event of events) yield event;
		},
	};
	return { handle, killed: () => killed };
}

/** A session whose every call fails with the stopped error: a dead VM behind a live worker. */
function deadFs(): FakeFs {
	const dead = async (): Promise<never> => {
		throw stoppedError();
	};
	return {
		readToString: dead,
		read: dead,
		write: dead,
		writeStream: dead,
		list: dead,
		stat: dead,
		mkdir: dead,
		remove: dead,
		removeDir: dead,
		rename: dead,
	};
}

function liveFs(files: Map<string, string>): FakeFs {
	return {
		readToString: async (path) => {
			const found = files.get(path);
			if (found === undefined) throw missingFileError("open");
			return found;
		},
		read: async (path) => {
			const found = files.get(path);
			if (found === undefined) throw missingFileError("open");
			return new TextEncoder().encode(found);
		},
		write: async (path, content) => {
			files.set(
				path,
				typeof content === "string" ? content : new TextDecoder().decode(content),
			);
		},
		writeStream: async (path) => {
			files.set(path, "");
			return {
				write: async (data: unknown) => {
					files.set(path, (files.get(path) ?? "") + String(data));
				},
				close: async () => {},
			};
		},
		list: async (path) => {
			const entries: { path: string; kind: string; size: number }[] = [];
			const prefix = path.endsWith("/") ? path : `${path}/`;
			for (const [file, contents] of files) {
				if (!file.startsWith(prefix)) continue;
				const rest = file.slice(prefix.length);
				if (rest.includes("/")) continue;
				entries.push({ path: file, kind: "file", size: contents.length });
			}
			return entries;
		},
		stat: async (path) => {
			const found = files.get(path);
			if (found === undefined) throw missingFileError("stat");
			return { kind: "file", size: found.length };
		},
		mkdir: async () => {},
		remove: async (path) => {
			files.delete(path);
		},
		removeDir: async (path) => {
			files.delete(path);
		},
		rename: async (from, to) => {
			const found = files.get(from);
			if (found === undefined) throw missingFileError("rename");
			files.set(to, found);
			files.delete(from);
		},
	};
}

test("a stopped sandbox wakes on read and the file is read, not reported missing", async () => {
	const files = new Map([["/work/notes.txt", "hello\n"]]);
	let awake = false;
	let boots = 0;
	const sandbox = fakeSandbox({
		fs: () => (awake ? liveFs(files) : deadFs()),
		ensureRunning: async () => {
			boots += 1;
			awake = true;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	expect(await client.read("/work/notes.txt")).toBe("hello\n");
	expect(boots).toBe(1);
});

test("a stopped sandbox wakes on write and the write lands", async () => {
	const files = new Map<string, string>();
	let awake = false;
	let boots = 0;
	const sandbox = fakeSandbox({
		fs: () => (awake ? liveFs(files) : deadFs()),
		ensureRunning: async () => {
			boots += 1;
			awake = true;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	await client.write("/work/new.txt", "written\n");
	expect(files.get("/work/new.txt")).toBe("written\n");
	expect(boots).toBe(1);
});

test("a stopped sandbox wakes on exec and the command runs once", async () => {
	const { handle: wokenHandle } = fakeExecHandle([
		{ kind: "stdout", data: new TextEncoder().encode("awake") },
		{ kind: "exited", code: 0 },
	]);
	let awake = false;
	let boots = 0;
	let commands = 0;
	const sandbox = fakeSandbox({
		fs: () => liveFs(new Map()),
		ensureRunning: async () => {
			boots += 1;
			awake = true;
		},
		execStreamWith: async () => {
			if (!awake) throw stoppedError();
			commands += 1;
			return wokenHandle;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	const result = await client.exec("/bin/echo awake", {});
	expect(result.code).toBe(0);
	expect(new TextDecoder().decode(result.stdout)).toBe("awake");
	expect(boots).toBe(1);
	// Only the acquisition retries: a command that started is never run twice.
	expect(commands).toBe(1);
});

test("parallel tool calls join one wake, not one boot each", async () => {
	const files = new Map([
		["/work/a.txt", "a\n"],
		["/work/b.txt", "b\n"],
		["/work/c.txt", "c\n"],
	]);
	let boots = 0;
	let awake = false;
	let resolveWake: (() => void) | undefined;
	const sandbox = fakeSandbox({
		status: async () => (awake ? "running" : "stopped"),
		fs: () => liveFs(files),
		ensureRunning: () =>
			new Promise<void>((resolve) => {
				boots += 1;
				resolveWake = () => {
					awake = true;
					resolve();
				};
			}),
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	const pending = Promise.all([
		client.read("/work/a.txt"),
		client.read("/work/b.txt"),
		client.read("/work/c.txt"),
	]);
	await Bun.sleep(10);
	// All three found the dead session while the wake is still in flight.
	expect(boots).toBe(1);
	resolveWake?.();
	expect(await pending).toEqual(["a\n", "b\n", "c\n"]);
	expect(boots).toBe(1);
});

test("a wake asks control to start the sandbox before attaching", async () => {
	const files = new Map([["/work/notes.txt", "hello\n"]]);
	const order: string[] = [];
	let awake = false;
	let starts = 0;
	const sandbox = fakeSandbox({
		status: async () => (awake ? "running" : "stopped"),
		fs: () => {
			order.push("fs");
			return liveFs(files);
		},
		ping: async () => {
			order.push("ping");
			awake = true;
		},
		ensureRunning: async () => {
			starts += 1;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox, async () => {
		order.push("control");
	});

	expect(await client.read("/work/notes.txt")).toBe("hello\n");
	// Control starts it with the vault's value; this side only attaches. Starting here is
	// what resolved the secret's source from an environment that never had it (issue #13).
	expect(order).toEqual(["control", "ping", "fs"]);
	expect(starts).toBe(0);
});

test("a wake control refuses does not start the sandbox here", async () => {
	let starts = 0;
	let pings = 0;
	let operations = 0;
	const sandbox = fakeSandbox({
		status: async () => "stopped",
		fs: () => {
			operations += 1;
			return liveFs(new Map());
		},
		ping: async () => {
			pings += 1;
		},
		ensureRunning: async () => {
			starts += 1;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox, async () => {
		throw new Error(
			"invalid config: secret GITHUB_PAT: host environment variable GITHUB_PAT is not set",
		);
	});

	await expect(client.read("/work/notes.txt")).rejects.toThrow(
		/host environment variable GITHUB_PAT/,
	);
	expect(starts).toBe(0);
	expect(pings).toBe(0);
	expect(operations).toBe(0);
});

test("a genuine missing file is still null, without waking", async () => {
	let wakes = 0;
	const sandbox = fakeSandbox({
		status: async () => "running",
		fs: () => liveFs(new Map()),
		ping: async () => {
			wakes += 1;
		},
		ensureRunning: async () => {
			wakes += 1;
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	expect(await client.read("/work/nope.txt")).toBeNull();
	expect(await client.stat("/work/nope.txt")).toBeNull();
	expect(await client.list("/work/nope")).toEqual([]);
	expect(wakes).toBe(0);
});

test("a same-name replacement is never woken: no retry on a different machine", async () => {
	// Reads keep their contract — anything that is not a stopped sandbox still answers
	// null, which resource loading depends on — but the call must never wake and retry
	// against a different machine behind the same name.
	const replaced = async (): Promise<never> => {
		throw new SandboxReplacedError('sandbox "acornd-fake-0000" was replaced');
	};
	const replacingFs: FakeFs = {
		...liveFs(new Map()),
		readToString: replaced,
	};
	let boots = 0;
	const wake = async (): Promise<void> => {
		boots += 1;
	};
	const sandbox = fakeSandbox({
		status: async () => "running",
		fs: () => replacingFs,
		ping: wake,
		ensureRunning: wake,
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	expect(await client.read("/work/notes.txt")).toBeNull();
	expect(boots).toBe(0);
	// A throwing operation surfaces the replacement instead of waking.
	const replacingWriteFs: FakeFs = {
		...liveFs(new Map()),
		write: replaced,
	};
	const writerSandbox = fakeSandbox({
		status: async () => "running",
		fs: () => replacingWriteFs,
		ping: wake,
		ensureRunning: wake,
	});
	const writer = new MicrosandboxClient("acornd-fake-0000", writerSandbox);
	await expect(writer.write("/work/notes.txt", "x")).rejects.toThrow(/replaced/);
	expect(boots).toBe(0);
});

test("a failed wake reports the wake's error", async () => {
	const sandbox = fakeSandbox({
		status: async () => "stopped",
		fs: () => liveFs(new Map()),
		ensureRunning: async () => {
			throw new Error("engine unavailable");
		},
	});
	const client = new MicrosandboxClient("acornd-fake-0000", sandbox);
	await expect(client.read("/work/notes.txt")).rejects.toThrow(/engine unavailable/);
});

test("a loaded SDK that is not the pinned engine refuses before touching the store", async () => {
	// The pin's value is checked against the gateway's by scripts/check-house-rules.mjs:
	// the two share the store, so one value in two languages must stay one value. The
	// message is spelled from the constant so a moved pin cannot leave a stale literal here.
	const want = `want ${ENGINE_VERSION}`;
	await checkEngineVersion(async () => ({ version: ENGINE_VERSION }));
	await expect(checkEngineVersion(async () => ({ version: "0.7.7" }))).rejects.toThrow(want);
	await expect(checkEngineVersion(async () => ({}))).rejects.toThrow(want);
	await expect(
		checkEngineVersion(async () => {
			throw new Error("unreadable");
		}),
	).rejects.toThrow(want);
});

test("isStoppedError tells a dead session from a missing file", () => {
	expect(isStoppedError(stoppedError())).toBe(true);
	expect(isStoppedError({ code: "sandboxNotRunning", message: "stopped" })).toBe(true);
	expect(isStoppedError(new Error('sandbox "x" has no agent endpoint (is it running?)'))).toBe(
		true,
	);
	expect(isStoppedError(missingFileError("stat"))).toBe(false);
	expect(isStoppedError(new SandboxReplacedError('sandbox "x" was replaced'))).toBe(false);
	expect(isStoppedError(new Error("boom"))).toBe(false);
});
