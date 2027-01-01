/**
 * A worker whose sandbox stopped before its resources were read: it asks control for a wake
 * while it is still starting, so it has to read the answer then (issue #208).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fakeSupervisor, type Fake } from "./fake-supervisor.ts";
import { cleanupScratch, tempDir, write } from "./scratch.ts";

let supervisor: Fake | undefined;
let worker: ReturnType<typeof Bun.spawn> | undefined;

afterAll(async () => {
	worker?.kill();
	await supervisor?.close();
	await cleanupScratch();
});

test("a wake asked for during startup is answered, and what came before it still is", async () => {
	const root = await tempDir("acornd-wake-");
	const workspace = join(root, "workspace");
	await mkdir(workspace);
	const config = { engine: "bwrap", workspace, home: join(root, "guest"), socket: "" };
	config.socket = join(root, "supervisor.sock");
	await write(join(root, "box.json"), JSON.stringify(config));

	const child = Bun.spawn(
		[
			"bun",
			"run",
			"src/main.ts",
			"--workspace",
			workspace,
			"--storage",
			join(root, "session.sqlite"),
			"--credentials",
			join(root, "credentials.json"),
			"--sandbox",
			"box",
			"--sandbox-engine",
			"bwrap",
		],
		{
			cwd: join(import.meta.dir, ".."),
			env: { ...process.env, ACORND_BWRAP_STATE: root, ACORND_DEV_PROVIDER: "1" },
			stdin: "pipe",
			stdout: "pipe",
			stderr: "inherit",
		},
	);
	worker = child;
	const send = (command: Record<string, unknown>): void => {
		void child.stdin.write(`${JSON.stringify(command)}\n`);
		void child.stdin.flush();
	};
	// Sent before the worker has started, as control sends it.
	send({ id: "c1", type: "describe" });

	let buffered = "";
	let wakes = 0;
	let described = false;
	for await (const chunk of child.stdout) {
		buffered += Buffer.from(chunk).toString("utf8");
		const lines = buffered.split("\n");
		buffered = lines.pop() ?? "";
		for (const line of lines) {
			const frame = JSON.parse(line) as { type: string; id: string; ok?: boolean };
			if (frame.type === "sandbox_wake") {
				wakes += 1;
				supervisor ??= await fakeSupervisor(root);
				send({ id: "w1", type: "sandbox_wake", replyTo: frame.id });
			}
			if (frame.type === "response" && frame.id === "c1") described = frame.ok === true;
		}
		if (described) break;
	}

	expect(wakes).toBe(1);
	expect(described).toBe(true);
	// The resources were read through the woken sandbox, not given up on.
	expect(supervisor?.files.map((file) => file.path)).toContain(join(workspace, "AGENTS.md"));
}, 20_000);
