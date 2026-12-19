import { describe, expect, it } from "vitest";
import { defaultHostCapabilities, defaultInputCapabilities } from "../capabilities";
import type { HostCapabilities, InputCapabilities } from "../bridge";
import {
	COMMAND_IDS,
	COMMAND_META,
	PALETTE_ACTION_IDS,
	createCommandRegistry,
	createConsoleCommands,
	handleShortcutEvent,
	installDesktopShortcuts,
	shortcutsEnabled,
	touchTargetsFor,
	visibleActionsFor,
	type ComposerCommandEnv,
	type ConsoleCommandEnv,
} from "../commands";
import type { ComposerChips, ComposerPins } from "../gatewayData";

interface Fixture {
	env: ConsoleCommandEnv;
	calls: string[];
}

function fixture(overrides: { composer?: Partial<ComposerCommandEnv> } = {}): Fixture {
	const calls: string[] = [];
	const pins: ComposerPins = {
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: true,
				authTypes: ["api_key"],
				models: [
					{
						id: "sonnet-4.5",
						name: "sonnet-4.5",
						thinkingLevels: ["low", "medium", "high"],
					},
				],
			},
		],
		agent: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
			definition: "general",
		},
		defaultModel: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: undefined,
			definition: undefined,
		},
		defaultThinking: "medium",
		defaultAgent: "general",
		inherited: { model: true, thinking: true, agent: true },
		agents: [{ name: "general", description: "default" }],
		subagent: false,
		can: {
			makeRoom: true,
			create: true,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: true,
		},
		resolvedAgentName: "general",
		hasConversation: true,
	};
	const chips: ComposerChips = { agent: "general", model: "sonnet-4.5", thinking: "medium" };
	const composer: ComposerCommandEnv = {
		realMode: true,
		text: "hello",
		attachments: [],
		blocked: null,
		sending: false,
		aborting: false,
		running: false,
		steerable: true,
		pins,
		chips,
		send: (mode) => {
			calls.push(`send:${mode ?? "null"}`);
		},
		attach: () => {
			calls.push("composer.attach");
		},
		upload: (files) => {
			calls.push(`composer.upload:${files.length}`);
		},
		togglePicker: (picker) => {
			calls.push(`composer.pick:${picker}`);
		},
		closePicker: () => {
			calls.push("composer.close");
		},
		setModel: (provider, modelId) => {
			calls.push(`composer.model:${provider ?? ""}/${modelId ?? ""}`);
		},
		setAgent: (definition) => {
			calls.push(`composer.agent:${definition ?? ""}`);
		},
		setEffort: (thinkingLevel) => {
			calls.push(`composer.effort:${thinkingLevel ?? ""}`);
		},
		resetPins: () => {
			calls.push("composer.reset");
		},
		...overrides.composer,
	};
	const env: ConsoleCommandEnv = {
		realMode: true,
		shortcutsEnabled: true,
		navigate: (target) => {
			calls.push(`navigate:${target.kind}`);
		},
		togglePalette: () => {
			calls.push("palette.toggle");
		},
		toggleShortcuts: () => {
			calls.push("shortcuts.toggle");
		},
		toggleInspector: () => {
			calls.push("inspector.toggle");
		},
		toggleTheme: () => {
			calls.push("theme.toggle");
		},
		connectGateway: () => {
			calls.push("gateway.connect");
		},
		selectedConversationId: "c1",
		conversations: [{ id: "c1", title: "First session", running: false, hidden: false }],
		can: {
			create: true,
			fork: true,
			hide: true,
			rename: true,
		},
		renamingId: undefined,
		compactOpen: false,
		compactCanConfirm: false,
		compactApplying: false,
		newSession: () => {
			calls.push("session.new");
		},
		selectConversation: (id) => {
			calls.push(`session.select:${id}`);
		},
		startRename: (conversation) => {
			calls.push(`session.rename:${conversation.id}`);
		},
		commitRename: (id, title) => {
			calls.push(`session.rename.commit:${id}:${title}`);
		},
		compact: (id) => {
			calls.push(`session.compact:${id}`);
		},
		confirmCompact: () => {
			calls.push("session.compact.confirm");
		},
		cancelCompact: () => {
			calls.push("session.compact.cancel");
		},
		hideConversation: (id, hidden) => {
			calls.push(`session.hide:${id}:${hidden}`);
		},
		forkConversation: (at) => {
			calls.push(`session.fork:${at}`);
		},
		stopRun: (id) => {
			calls.push(`session.stop:${id ?? "composer"}`);
		},
		copyText: (text) => {
			calls.push(`session.copy:${text}`);
		},
		composer,
	};
	return { env, calls };
}

describe("command registry", () => {
	it("has one metadata entry and label for every command id", () => {
		expect(new Set(COMMAND_IDS).size).toBe(COMMAND_IDS.length);
		const { env } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));
		expect(registry.list()).toEqual(COMMAND_IDS);
		for (const id of COMMAND_IDS) {
			const meta = registry.meta(id);
			expect(meta.label, id).not.toBe("");
			expect(meta.section, id).not.toBe("");
			expect(COMMAND_META[id], id).toBe(meta);
		}
		expect(registry.paletteIds()).toEqual(PALETTE_ACTION_IDS);
		for (const id of registry.paletteIds()) {
			expect(registry.meta(id).palette, id).toBe(true);
			expect(registry.meta(id).paletteKey, id).toBeTruthy();
		}
		expect(registry.shortcutIds()).toEqual(
			expect.arrayContaining([
				"session.new",
				"session.stop",
				"view.palette",
				"view.shortcuts",
				"view.inspector",
				"view.settings",
				"view.workspaces",
				"view.runs",
			]),
		);
	});

	it("gates availability and runs each handler once", async () => {
		const { env, calls } = fixture({
			composer: { text: "  " },
		});
		const registry = createCommandRegistry(createConsoleCommands(env));
		expect(registry.available("composer.send")).toBe(false);
		await expect(registry.run("composer.send")).resolves.toBe(false);
		expect(calls).toEqual([]);

		env.composer.text = "hello";
		expect(registry.available("composer.send")).toBe(true);
		await expect(registry.run("composer.send")).resolves.toBe(true);
		expect(calls).toEqual(["send:null"]);

		calls.length = 0;
		env.composer.running = true;
		env.composer.steerable = true;
		await registry.run("composer.queue");
		await registry.run("composer.steer");
		await registry.run("composer.send");
		expect(calls).toEqual(["send:followUp", "send:steer", "send:steer"]);

		calls.length = 0;
		env.composer.steerable = false;
		expect(registry.available("composer.steer")).toBe(false);
		await registry.run("composer.steer");
		await registry.run("composer.send");
		expect(calls).toEqual(["send:followUp"]);
	});

	it("gates session, picker and stop commands by their shared rule", async () => {
		const { env, calls } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));

		env.can.hide = false;
		expect(registry.available("session.hide")).toBe(false);
		await registry.run("session.hide");
		expect(calls).toEqual([]);
		env.can.hide = true;
		await registry.run("session.hide");
		expect(calls).toEqual(["session.hide:c1:true"]);

		calls.length = 0;
		env.can.fork = false;
		expect(registry.available("session.fork", { at: "1" })).toBe(false);
		await registry.run("session.fork", { at: "1" });
		env.can.fork = true;
		expect(registry.available("session.fork")).toBe(false);
		await registry.run("session.fork", { at: "1" });
		expect(calls).toEqual(["session.fork:1"]);

		calls.length = 0;
		env.composer.blocked = "no-provider";
		expect(registry.available("composer.send")).toBe(false);
		expect(registry.available("composer.pick.model")).toBe(false);
		expect(registry.available("composer.pick.agent")).toBe(false);
		expect(registry.available("composer.pick.effort")).toBe(false);
		expect(registry.available("composer.attach")).toBe(false);
		env.composer.blocked = null;

		if (env.composer.pins !== undefined) {
			env.composer.pins = { ...env.composer.pins, subagent: true };
		}
		expect(registry.available("composer.pick.model")).toBe(false);
		expect(registry.available("composer.pick.agent")).toBe(false);
		expect(registry.available("composer.pick.effort")).toBe(false);

		calls.length = 0;
		expect(registry.available("session.stop")).toBe(false);
		await registry.run("session.stop");
		expect(calls).toEqual([]);
		env.composer.running = true;
		expect(registry.available("session.stop")).toBe(true);
		await registry.run("session.stop");
		expect(calls).toEqual(["session.stop:composer"]);
		env.composer.aborting = true;
		expect(registry.available("session.stop")).toBe(false);

		env.renamingId = "c1";
		expect(registry.available("session.rename.commit", { conversationId: "c1" })).toBe(true);
		expect(registry.available("session.rename.commit", { conversationId: "c2" })).toBe(false);
	});

	it("runs palette actions through the same handlers and navigation targets", async () => {
		const { env, calls } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));
		await registry.run("view.settings");
		await registry.run("view.workspaces");
		await registry.run("view.runs");
		await registry.run("view.gateways");
		await registry.run("view.inspector");
		await registry.run("view.palette");
		await registry.run("view.shortcuts");
		await registry.run("view.shortcuts");
		expect(calls).toEqual([
			"navigate:settings",
			"navigate:workspaces",
			"navigate:runs",
			"navigate:gateways",
			"inspector.toggle",
			"palette.toggle",
			"shortcuts.toggle",
			"shortcuts.toggle",
		]);

		env.shortcutsEnabled = false;
		expect(registry.available("view.shortcuts")).toBe(false);
		calls.length = 0;
		await registry.run("view.shortcuts");
		expect(calls).toEqual([]);
	});

	it("routes picker, pin and upload actions through commands", async () => {
		const { env, calls } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));
		await registry.run("composer.pick.model");
		await registry.run("composer.pick.agent");
		await registry.run("composer.pick.effort");
		await registry.run("composer.pick.all");
		await registry.run("composer.set.model", { provider: "anthropic", modelId: "sonnet-4.5" });
		await registry.run("composer.set.effort", { thinkingLevel: "high" });
		await registry.run("composer.set.agent", { definition: "reviewer" });
		await registry.run("composer.reset.pins");
		await registry.run("composer.attach");
		await registry.run("composer.upload", { files: [new File(["x"], "x.txt")] });
		await registry.run("composer.close.picker");
		expect(calls).toEqual([
			"composer.pick:model",
			"composer.pick:agent",
			"composer.pick:model",
			"composer.pick:all",
			"composer.model:anthropic/sonnet-4.5",
			"composer.effort:high",
			"composer.agent:reviewer",
			"composer.reset",
			"composer.attach",
			"composer.upload:1",
			"composer.close",
		]);
	});
});

describe("desktop shortcut layer", () => {
	it("binds desktop shortcuts and runs each command once", () => {
		const { env, calls } = fixture({
			composer: { running: true },
		});
		const registry = createCommandRegistry(createConsoleCommands(env));
		const dispose = installDesktopShortcuts(
			() => registry,
			defaultHostCapabilities("desktop"),
			defaultInputCapabilities("desktop"),
		);
		try {
			const palette = new KeyboardEvent("keydown", {
				key: "k",
				metaKey: true,
				cancelable: true,
			});
			window.dispatchEvent(palette);
			expect(palette.defaultPrevented).toBe(true);
			expect(calls).toEqual(["palette.toggle"]);

			calls.length = 0;
			const stop = new KeyboardEvent("keydown", {
				key: ".",
				ctrlKey: true,
				cancelable: true,
			});
			window.dispatchEvent(stop);
			expect(stop.defaultPrevented).toBe(true);
			expect(calls).toEqual(["session.stop:composer"]);
		} finally {
			dispose();
		}
	});

	it("does not bind or run shortcuts when disabled, web or touch input", () => {
		const { env, calls } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));
		const cases: Array<{
			name: string;
			capabilities: HostCapabilities;
			input: InputCapabilities;
		}> = [
			{
				name: "capability off",
				capabilities: { ...defaultHostCapabilities("desktop"), shortcuts: false },
				input: defaultInputCapabilities("desktop"),
			},
			{
				name: "mobile",
				capabilities: { ...defaultHostCapabilities("mobile"), shortcuts: true },
				input: defaultInputCapabilities("mobile"),
			},
			{
				name: "touch input on wide desktop",
				capabilities: defaultHostCapabilities("desktop"),
				input: { touch: true, hover: false, pointer: "coarse" },
			},
			{
				name: "web default",
				capabilities: defaultHostCapabilities("web"),
				input: defaultInputCapabilities("web"),
			},
		];
		for (const testCase of cases) {
			expect(shortcutsEnabled(testCase.capabilities, testCase.input), testCase.name).toBe(
				false,
			);
			const dispose = installDesktopShortcuts(
				() => registry,
				testCase.capabilities,
				testCase.input,
			);
			const event = new KeyboardEvent("keydown", {
				key: "k",
				metaKey: true,
				cancelable: true,
			});
			window.dispatchEvent(event);
			expect(event.defaultPrevented, testCase.name).toBe(false);
			expect(
				handleShortcutEvent(registry, event, testCase.capabilities, testCase.input),
				testCase.name,
			).toBe(false);
			dispose();
		}
		expect(calls).toEqual([]);
	});

	it("derives visible actions and touch targets from input capability, not layout", () => {
		const cases: Array<[InputCapabilities, boolean, boolean]> = [
			[{ touch: false, hover: true, pointer: "fine" }, false, false],
			[{ touch: true, hover: false, pointer: "coarse" }, true, true],
			[{ touch: false, hover: false, pointer: "coarse" }, true, true],
			[{ touch: true, hover: true, pointer: "fine" }, true, true],
		];
		for (const [input, visible, targets] of cases) {
			expect(visibleActionsFor(input)).toBe(visible);
			expect(touchTargetsFor(input)).toBe(targets);
		}
	});

	it("leaves a matched but unavailable shortcut alone", () => {
		const { env, calls } = fixture();
		const registry = createCommandRegistry(createConsoleCommands(env));
		const event = new KeyboardEvent("keydown", {
			key: ".",
			metaKey: true,
			cancelable: true,
		});
		expect(
			handleShortcutEvent(
				registry,
				event,
				defaultHostCapabilities("desktop"),
				defaultInputCapabilities("desktop"),
			),
		).toBe(false);
		expect(event.defaultPrevented).toBe(false);
		expect(calls).toEqual([]);
	});
});
