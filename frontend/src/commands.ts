import type { HostCapabilities, InputCapabilities } from "./bridgeContract";
import type { RouteTarget } from "./routes";
import {
	authenticatedModelProviders,
	thinkingLevelsFor,
	type ComposerAttachment,
	type ComposerBlocked,
	type ComposerChips,
	type ComposerPins,
	type QueuedMode,
} from "./gatewayData";

export interface ShortcutBinding {
	key: string;
	code?: string;
	mod?: boolean;
	shift?: boolean;
	alt?: boolean;
}

export type CommandSection = "Sessions" | "Actions" | "Composer" | "Windows";

export interface CommandMeta {
	label: string;
	section: CommandSection;
	palette: boolean;
	paletteLabel?: string;
	paletteKey?: string;
	paletteIcon?: string;
	shortcut?: ShortcutBinding;
	shortcutLabel?: string;
}

export const COMMAND_IDS = [
	"session.new",
	"session.select",
	"session.copy",
	"session.fork",
	"session.compact",
	"session.compact.confirm",
	"session.compact.cancel",
	"session.rename",
	"session.rename.commit",
	"session.hide",
	"session.stop",
	"composer.send",
	"composer.queue",
	"composer.steer",
	"composer.attach",
	"composer.upload",
	"composer.pick.model",
	"composer.pick.agent",
	"composer.pick.effort",
	"composer.pick.all",
	"composer.close.picker",
	"composer.set.model",
	"composer.set.agent",
	"composer.set.effort",
	"composer.reset.pins",
	"view.palette",
	"view.shortcuts",
	"view.inspector",
	"view.settings",
	"view.workspaces",
	"view.runs",
	"view.gateways",
	"gateway.connect",
	"app.theme.toggle",
] as const;

export type CommandId = (typeof COMMAND_IDS)[number];

export const COMMAND_META: Record<CommandId, CommandMeta> = {
	"session.new": {
		label: "New session",
		section: "Actions",
		palette: true,
		paletteKey: "action-new",
		paletteIcon: "+",
		shortcut: { key: "n", mod: true },
		shortcutLabel: "⌘N",
	},
	"session.select": { label: "Open session", section: "Sessions", palette: false },
	"session.copy": { label: "Copy", section: "Actions", palette: false },
	"session.fork": { label: "Fork", section: "Actions", palette: false },
	"session.compact": {
		label: "Compact…",
		section: "Actions",
		palette: true,
		paletteLabel: "Compact session",
		paletteKey: "action-compact",
		paletteIcon: "⌘",
	},
	"session.compact.confirm": { label: "Compact", section: "Actions", palette: false },
	"session.compact.cancel": { label: "Cancel", section: "Actions", palette: false },
	"session.rename": { label: "Rename", section: "Actions", palette: false },
	"session.rename.commit": { label: "Save title", section: "Actions", palette: false },
	"session.hide": {
		label: "Hide",
		section: "Actions",
		palette: true,
		paletteLabel: "Hide session",
		paletteKey: "action-hide",
		paletteIcon: "⌘",
	},
	"session.stop": {
		label: "Stop run",
		section: "Actions",
		palette: true,
		paletteKey: "action-stop",
		paletteIcon: "⌘",
		shortcut: { key: ".", mod: true },
		shortcutLabel: "⌘.",
	},
	"composer.send": { label: "Send", section: "Composer", palette: false },
	"composer.queue": { label: "Queue", section: "Composer", palette: false },
	"composer.steer": { label: "Steer", section: "Composer", palette: false },
	"composer.attach": { label: "Attach", section: "Composer", palette: false },
	"composer.upload": { label: "Upload", section: "Composer", palette: false },
	"composer.pick.model": { label: "Choose model", section: "Composer", palette: false },
	"composer.pick.agent": { label: "Choose agent", section: "Composer", palette: false },
	"composer.pick.effort": { label: "Choose effort", section: "Composer", palette: false },
	"composer.pick.all": {
		label: "Choose agent, model and effort",
		section: "Composer",
		palette: false,
	},
	"composer.close.picker": { label: "Close picker", section: "Composer", palette: false },
	"composer.set.model": { label: "Set model", section: "Composer", palette: false },
	"composer.set.agent": { label: "Set agent", section: "Composer", palette: false },
	"composer.set.effort": { label: "Set effort", section: "Composer", palette: false },
	"composer.reset.pins": { label: "Reset to defaults", section: "Composer", palette: false },
	"view.palette": {
		label: "Command palette",
		section: "Windows",
		palette: false,
		shortcut: { key: "k", mod: true },
		shortcutLabel: "⌘K",
	},
	"view.shortcuts": {
		label: "Keyboard shortcuts",
		section: "Actions",
		palette: true,
		paletteKey: "action-shortcuts",
		paletteIcon: "⌘",
		shortcut: { key: "/", mod: true },
		shortcutLabel: "⌘/",
	},
	"view.inspector": {
		label: "Toggle Inspector",
		section: "Actions",
		palette: true,
		paletteKey: "action-inspector",
		paletteIcon: "⌘",
		shortcut: { key: "i", mod: true },
		shortcutLabel: "⌘I",
	},
	"view.settings": {
		label: "Open Settings",
		section: "Actions",
		palette: true,
		paletteKey: "action-settings",
		paletteIcon: "⌘",
		shortcut: { key: ",", mod: true },
		shortcutLabel: "⌘,",
	},
	"view.workspaces": {
		label: "Open Workspaces",
		section: "Actions",
		palette: true,
		paletteKey: "action-workspaces",
		paletteIcon: "⌘",
		shortcut: { key: "w", mod: true, shift: true },
		shortcutLabel: "⇧⌘W",
	},
	"view.runs": {
		label: "Open Runs",
		section: "Actions",
		palette: true,
		paletteKey: "action-runs",
		paletteIcon: "⌘",
		shortcut: { key: "r", code: "KeyR", mod: true, alt: true },
		shortcutLabel: "⌥⌘R",
	},
	"view.gateways": {
		label: "Open Gateways",
		section: "Actions",
		palette: true,
		paletteKey: "action-gateways",
		paletteIcon: "G",
	},
	"gateway.connect": { label: "Connect gateway…", section: "Actions", palette: false },
	"app.theme.toggle": { label: "Toggle theme", section: "Actions", palette: false },
};

/** Action rows shown in the command palette, in the same order as the wide console. */
export const PALETTE_ACTION_IDS: readonly CommandId[] = [
	"session.new",
	"view.settings",
	"view.workspaces",
	"view.runs",
	"view.gateways",
	"view.shortcuts",
	"view.inspector",
	"session.compact",
	"session.hide",
	"session.stop",
];

export interface CommandInvocation {
	conversationId?: string | undefined;
	title?: string | undefined;
	at?: string | undefined;
	text?: string | undefined;
	hidden?: boolean | undefined;
	files?: File[] | undefined;
	provider?: string | undefined;
	modelId?: string | undefined;
	thinkingLevel?: string | undefined;
	definition?: string | undefined;
}

export interface CommandSpecInput {
	enabled: (invocation: CommandInvocation) => boolean;
	run: (invocation: CommandInvocation) => void | Promise<void>;
}

export interface CommandRegistry {
	list(): readonly CommandId[];
	meta(id: CommandId): CommandMeta;
	available(id: CommandId, invocation?: CommandInvocation): boolean;
	run(id: CommandId, invocation?: CommandInvocation): Promise<boolean>;
	paletteIds(): readonly CommandId[];
	shortcutIds(): readonly CommandId[];
}

export function createCommandRegistry(specs: Record<CommandId, CommandSpecInput>): CommandRegistry {
	const shortcutIds = COMMAND_IDS.filter((id) => COMMAND_META[id].shortcut !== undefined);
	return {
		list(): readonly CommandId[] {
			return COMMAND_IDS;
		},
		meta(id: CommandId): CommandMeta {
			return COMMAND_META[id];
		},
		available(id: CommandId, invocation: CommandInvocation = {}): boolean {
			return specs[id].enabled(invocation);
		},
		async run(id: CommandId, invocation: CommandInvocation = {}): Promise<boolean> {
			if (!specs[id].enabled(invocation)) return false;
			await specs[id].run(invocation);
			return true;
		},
		paletteIds(): readonly CommandId[] {
			return PALETTE_ACTION_IDS;
		},
		shortcutIds(): readonly CommandId[] {
			return shortcutIds;
		},
	};
}

export interface CommandConversation {
	id: string;
	title: string;
	running: boolean;
	hidden: boolean;
}

export interface CommandCan {
	create: boolean;
	fork: boolean;
	hide: boolean;
	rename: boolean;
}

export interface ComposerCommandEnv {
	realMode: boolean;
	text: string;
	attachments: ComposerAttachment[];
	blocked: ComposerBlocked;
	sending: boolean;
	aborting: boolean;
	running: boolean;
	steerable: boolean;
	pins: ComposerPins | undefined;
	chips: ComposerChips | undefined;
	send(mode: QueuedMode | null): Promise<void> | void;
	attach(): void;
	upload(files: File[]): void;
	togglePicker(picker: "model" | "agent" | "all"): void;
	closePicker(): void;
	setModel(provider: string | undefined, modelId: string | undefined): void;
	setAgent(definition: string | undefined): void;
	setEffort(thinkingLevel: string | undefined): void;
	resetPins(): void;
}

export interface ConsoleCommandEnv {
	realMode: boolean;
	shortcutsEnabled: boolean;
	navigate(target: RouteTarget): void;
	togglePalette(): void;
	toggleShortcuts(): void;
	toggleInspector(): void;
	toggleTheme(): void;
	connectGateway(): void;
	selectedConversationId: string | undefined;
	conversations: readonly CommandConversation[];
	can: CommandCan;
	renamingId: string | undefined;
	compactOpen: boolean;
	compactCanConfirm: boolean;
	compactApplying: boolean;
	newSession(): Promise<void> | void;
	selectConversation(conversationId: string): void;
	startRename(conversation: CommandConversation): void;
	commitRename(conversationId: string, title: string): Promise<void> | void;
	compact(conversationId: string): void;
	confirmCompact(): Promise<void> | void;
	cancelCompact(): void;
	hideConversation(conversationId: string, hidden: boolean): Promise<void> | void;
	forkConversation(at: string): Promise<void> | void;
	stopRun(conversationId: string | undefined): Promise<void> | void;
	copyText(text: string): Promise<void> | void;
	composer: ComposerCommandEnv;
}

function targetConversation(
	env: ConsoleCommandEnv,
	invocation: CommandInvocation,
): CommandConversation | undefined {
	const id = invocation.conversationId ?? env.selectedConversationId;
	if (id === undefined) return undefined;
	return env.conversations.find((conversation) => conversation.id === id);
}

function composerHasContent(composer: ComposerCommandEnv): boolean {
	return (
		composer.text.trim() !== "" ||
		composer.attachments.some((attachment) => attachment.status === "ready")
	);
}

function composerUploading(composer: ComposerCommandEnv): boolean {
	return composer.attachments.some((attachment) => attachment.status === "uploading");
}

function composerCanSubmit(composer: ComposerCommandEnv): boolean {
	return (
		composer.blocked === null &&
		!composer.sending &&
		composerHasContent(composer) &&
		!composerUploading(composer)
	);
}

function composerLocked(composer: ComposerCommandEnv): boolean {
	if (composer.pins === undefined) return false;
	return (
		composer.blocked !== null ||
		composer.pins.subagent ||
		!composer.pins.hasConversation ||
		composer.sending ||
		!composer.pins.can.model
	);
}

function composerModelDisabled(composer: ComposerCommandEnv): boolean {
	if (!composer.realMode) return false;
	if (composerLocked(composer)) return true;
	if (composer.pins === undefined) return true;
	return authenticatedModelProviders(composer.pins.providers).length === 0;
}

function composerAgentDisabled(composer: ComposerCommandEnv): boolean {
	if (!composer.realMode) return false;
	if (composerLocked(composer)) return true;
	if (composer.pins === undefined) return true;
	return composer.pins.agents.length === 0;
}

function composerEffortDisabled(composer: ComposerCommandEnv): boolean {
	if (!composer.realMode) return false;
	if (composerLocked(composer)) return true;
	if (composer.pins === undefined || composer.chips === undefined) return true;
	if (authenticatedModelProviders(composer.pins.providers).length === 0) return true;
	const provider = composer.pins.agent?.provider || composer.pins.defaultModel?.provider || "";
	const modelId = composer.pins.agent?.modelId || composer.pins.defaultModel?.modelId || "";
	const currentThinking = composer.chips.thinking === "none" ? "" : composer.chips.thinking;
	const supported = thinkingLevelsFor(composer.pins.providers, provider, modelId);
	const levels =
		supported.length > 0 ? supported : currentThinking !== "" ? [currentThinking] : [];
	return levels.length === 0;
}

function composerAttachDisabled(composer: ComposerCommandEnv): boolean {
	if (!composer.realMode) return false;
	if (composer.pins === undefined) return true;
	return (
		composer.blocked !== null ||
		composer.pins.subagent ||
		!composer.pins.hasConversation ||
		composer.sending
	);
}

function stopEnabled(env: ConsoleCommandEnv, invocation: CommandInvocation): boolean {
	if (!env.realMode) return true;
	if (invocation.conversationId !== undefined) {
		const conversation = env.conversations.find(
			(item) => item.id === invocation.conversationId,
		);
		return conversation !== undefined && conversation.running;
	}
	const composer = env.composer;
	return (
		(composer.running || composer.sending) &&
		!composer.aborting &&
		!(composer.sending && !composer.running)
	);
}

export function createConsoleCommands(env: ConsoleCommandEnv): Record<CommandId, CommandSpecInput> {
	const composer = env.composer;
	const targetExists = (invocation: CommandInvocation): boolean =>
		targetConversation(env, invocation) !== undefined;
	const targetId = (invocation: CommandInvocation): string =>
		invocation.conversationId ?? env.selectedConversationId ?? "";
	const canRename = (invocation: CommandInvocation): boolean =>
		env.realMode && env.can.rename && targetExists(invocation);
	const canHide = (invocation: CommandInvocation): boolean =>
		!env.realMode || (env.can.hide && targetExists(invocation));
	const canCompact = (invocation: CommandInvocation): boolean =>
		!env.realMode || targetExists(invocation);
	const canFork = (invocation: CommandInvocation): boolean =>
		env.realMode &&
		env.can.fork &&
		env.selectedConversationId !== undefined &&
		(invocation.at ?? "") !== "";
	const canSelect = (invocation: CommandInvocation): boolean =>
		invocation.conversationId !== undefined && invocation.conversationId !== "";

	return {
		"session.new": {
			enabled: () => (!env.realMode ? true : env.can.create),
			run: () => env.newSession(),
		},
		"session.select": {
			enabled: canSelect,
			run: (invocation) => {
				if (invocation.conversationId !== undefined) {
					env.selectConversation(invocation.conversationId);
				}
			},
		},
		"session.copy": {
			enabled: () => true,
			run: (invocation) => env.copyText(invocation.text ?? ""),
		},
		"session.fork": {
			enabled: canFork,
			run: (invocation) => env.forkConversation(invocation.at ?? ""),
		},
		"session.compact": {
			enabled: canCompact,
			run: (invocation) => env.compact(targetId(invocation)),
		},
		"session.compact.confirm": {
			enabled: () => env.compactCanConfirm,
			run: () => env.confirmCompact(),
		},
		"session.compact.cancel": {
			enabled: () => env.compactOpen && !env.compactApplying,
			run: () => env.cancelCompact(),
		},
		"session.rename": {
			enabled: canRename,
			run: (invocation) => {
				const conversation = targetConversation(env, invocation);
				if (conversation !== undefined) env.startRename(conversation);
			},
		},
		"session.rename.commit": {
			enabled: (invocation) =>
				env.realMode &&
				env.renamingId !== undefined &&
				invocation.conversationId === env.renamingId,
			run: (invocation) =>
				env.commitRename(invocation.conversationId ?? "", invocation.title ?? ""),
		},
		"session.hide": {
			enabled: canHide,
			run: (invocation) =>
				env.hideConversation(targetId(invocation), invocation.hidden ?? true),
		},
		"session.stop": {
			enabled: (invocation) => stopEnabled(env, invocation),
			run: (invocation) => env.stopRun(invocation.conversationId),
		},
		"composer.send": {
			enabled: () => composerCanSubmit(composer),
			run: () =>
				composer.send(
					env.realMode && composer.running
						? composer.steerable
							? "steer"
							: "followUp"
						: null,
				),
		},
		"composer.queue": {
			enabled: () => env.realMode && composer.running && composerCanSubmit(composer),
			run: () => composer.send("followUp"),
		},
		"composer.steer": {
			enabled: () =>
				env.realMode &&
				composer.running &&
				composer.steerable &&
				composerCanSubmit(composer),
			run: () => composer.send("steer"),
		},
		"composer.attach": {
			enabled: () => !composerAttachDisabled(composer),
			run: () => composer.attach(),
		},
		"composer.upload": {
			enabled: () => env.realMode,
			run: (invocation) => {
				if (invocation.files !== undefined && invocation.files.length > 0) {
					composer.upload(invocation.files);
				}
			},
		},
		"composer.pick.model": {
			enabled: () => !composerModelDisabled(composer),
			run: () => composer.togglePicker("model"),
		},
		"composer.pick.agent": {
			enabled: () => !composerAgentDisabled(composer),
			run: () => composer.togglePicker("agent"),
		},
		"composer.pick.effort": {
			enabled: () => !composerEffortDisabled(composer),
			run: () => composer.togglePicker("model"),
		},
		"composer.pick.all": {
			enabled: () =>
				!composerModelDisabled(composer) ||
				!composerAgentDisabled(composer) ||
				!composerEffortDisabled(composer),
			run: () => composer.togglePicker("all"),
		},
		"composer.close.picker": {
			enabled: () => true,
			run: () => composer.closePicker(),
		},
		"composer.set.model": {
			enabled: () => true,
			run: (invocation) => composer.setModel(invocation.provider, invocation.modelId),
		},
		"composer.set.agent": {
			enabled: () => true,
			run: (invocation) => composer.setAgent(invocation.definition),
		},
		"composer.set.effort": {
			enabled: () => true,
			run: (invocation) => composer.setEffort(invocation.thinkingLevel),
		},
		"composer.reset.pins": {
			enabled: () => true,
			run: () => composer.resetPins(),
		},
		"view.palette": {
			enabled: () => true,
			run: () => env.togglePalette(),
		},
		"view.shortcuts": {
			enabled: () => env.shortcutsEnabled,
			run: () => env.toggleShortcuts(),
		},
		"view.inspector": {
			enabled: () => true,
			run: () => env.toggleInspector(),
		},
		"view.settings": {
			enabled: () => true,
			run: () => env.navigate({ kind: "settings" }),
		},
		"view.workspaces": {
			enabled: () => true,
			run: () => env.navigate({ kind: "workspaces" }),
		},
		"view.runs": {
			enabled: () => true,
			run: () => env.navigate({ kind: "runs" }),
		},
		"view.gateways": {
			enabled: () => true,
			run: () => env.navigate({ kind: "gateways" }),
		},
		"gateway.connect": {
			enabled: () => true,
			run: () => env.connectGateway(),
		},
		"app.theme.toggle": {
			enabled: () => true,
			run: () => env.toggleTheme(),
		},
	};
}

export function visibleActionsFor(input: InputCapabilities): boolean {
	return input.touch || !input.hover;
}

export function touchTargetsFor(input: InputCapabilities): boolean {
	return input.touch || input.pointer === "coarse";
}

export function shortcutsEnabled(
	capabilities: HostCapabilities,
	input: InputCapabilities,
): boolean {
	return capabilities.shortcuts && !input.touch;
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding): boolean {
	const wantsMod = binding.mod === true;
	const mod = event.metaKey || event.ctrlKey;
	if (wantsMod !== mod) return false;
	if ((binding.shift === true) !== event.shiftKey) return false;
	if ((binding.alt === true) !== event.altKey) return false;
	if (binding.code !== undefined && event.code === binding.code) return true;
	return event.key.toLowerCase() === binding.key.toLowerCase();
}

export function handleShortcutEvent(
	registry: CommandRegistry,
	event: KeyboardEvent,
	capabilities: HostCapabilities,
	input: InputCapabilities,
): boolean {
	if (!shortcutsEnabled(capabilities, input)) return false;
	for (const id of registry.shortcutIds()) {
		const binding = registry.meta(id).shortcut;
		if (binding === undefined || !matchesShortcut(event, binding)) continue;
		if (!registry.available(id)) return false;
		event.preventDefault();
		void registry.run(id);
		return true;
	}
	return false;
}

export function installDesktopShortcuts(
	getRegistry: () => CommandRegistry,
	capabilities: HostCapabilities,
	input: InputCapabilities,
): () => void {
	if (!shortcutsEnabled(capabilities, input)) return () => {};
	const onKey = (event: KeyboardEvent): void => {
		handleShortcutEvent(getRegistry(), event, capabilities, input);
	};
	window.addEventListener("keydown", onKey);
	return () => {
		window.removeEventListener("keydown", onKey);
	};
}
