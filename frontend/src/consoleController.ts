import { useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type {
	CompactPreview,
	ConversationAgentChange,
	HostCapabilities,
	InputCapabilities,
} from "./bridge";
import {
	createCommandRegistry,
	createConsoleCommands,
	installDesktopShortcuts,
	shortcutsEnabled,
	type CommandCan,
	type CommandConversation,
	type ConsoleCommandEnv,
} from "./commands";
import { copyText } from "./lib/clipboard";
import {
	formatConversationAge,
	formatConversationCost,
	groupConversations,
	useGatewayConsoleData,
	type QueuedMode,
} from "./gatewayData";
import { activeGateway, requestNewGateway, useGatewayStore } from "./gateways";
import { sessions, type SessionRow } from "./mock";
import type { NavigationHost } from "./routes";
import { toTranscript, type EntryView } from "./wire";
import { onWorkspaceSwitch, rememberActiveWorkspace } from "./workspaceScope";

export interface CompactDialogState {
	conversationId: string;
	loading: boolean;
	preview?: CompactPreview | undefined;
	error?: string | undefined;
	applying: boolean;
}

export interface SessionMenuState {
	id: string;
	x: number;
	y: number;
}

export interface ConsoleControllerOptions {
	navigation: NavigationHost;
	capabilities: HostCapabilities;
	input: InputCapabilities;
	initialInspectorOpen: boolean;
	onToggleShortcuts: () => void;
	onToggleTheme: () => void;
}

export function useConsoleController({
	navigation,
	capabilities,
	input,
	initialInspectorOpen,
	onToggleShortcuts,
	onToggleTheme,
}: ConsoleControllerOptions) {
	const [entries, setEntries] = useState<EntryView[]>([]);
	const [selectedId, setSelectedId] = useState("1");
	const [inspectorOpen, setInspectorOpen] = useState(initialInspectorOpen);
	const [paletteOpen, setPaletteOpen] = useState(
		() => new URLSearchParams(window.location.search).get("palette") === "1",
	);
	const [agent, setAgent] = useState("general");
	const [model, setModel] = useState("sonnet-4.5");
	const [effort, setEffort] = useState("medium");
	const [text, setText] = useState("");
	const [picker, setPicker] = useState<"model" | "agent" | "all" | null>(null);
	const [focusSignal, setFocusSignal] = useState(0);
	const [createdSessions, setCreatedSessions] = useState<SessionRow[]>([]);
	const nextSessionId = useRef(1);
	const gatewayStore = useGatewayStore();
	const gateway = activeGateway(gatewayStore);
	const gatewayState = gateway?.state ?? "saved";
	const [switcherOpen, setSwitcherOpen] = useState(false);
	const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
	const [showHidden, setShowHidden] = useState(false);
	const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null);
	const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
	const renameDoneRef = useRef(false);
	const [compactDialog, setCompactDialog] = useState<CompactDialogState | null>(null);
	const compactRequestRef = useRef(0);
	const [composerSending, setComposerSending] = useState(false);
	const [composerAborting, setComposerAborting] = useState(false);
	const composerSendingRef = useRef(false);
	const composerAbortingRef = useRef(false);
	const composerInputRef = useRef<HTMLTextAreaElement>(null);
	const composerFileInputRef = useRef<HTMLInputElement>(null);
	const realMode = desktopBridge().kind !== "preview";
	const real = useGatewayConsoleData(realMode && gatewayState === "connected", gateway?.id);
	const shortcutsOn = shortcutsEnabled(capabilities, input);
	const multiGateway = capabilities.multiGateway;

	useEffect(() => {
		if (realMode) return;
		if (gatewayState !== "connected") {
			if (
				gatewayState === "connecting" ||
				gatewayState === "offline" ||
				gatewayState === "unauthorized"
			) {
				setEntries([]);
			}
			return;
		}
		let alive = true;
		void desktopBridge()
			.snapshot()
			.then((snapshot) => {
				if (!alive) return;
				setEntries(toTranscript(snapshot.view));
			});
		return () => {
			alive = false;
		};
	}, [gateway?.id, gatewayState, realMode]);

	useEffect(() => {
		setShowHidden(false);
		setSessionMenu(null);
		setRenaming(null);
		setCompactDialog(null);
	}, [gateway?.id, real.workspaceName]);

	useEffect(() => {
		if (!realMode || real.workspaceName === "") return;
		rememberActiveWorkspace(real.workspaceName);
	}, [realMode, real.workspaceName]);

	const currentWorkspaceName = real.workspaceName;
	const selectRealWorkspace = real.selectWorkspace;
	useEffect(() => {
		if (!realMode) return;
		return onWorkspaceSwitch((name) => {
			if (name !== "" && name !== currentWorkspaceName) selectRealWorkspace(name);
		});
	}, [realMode, currentWorkspaceName, selectRealWorkspace]);

	useEffect(() => {
		if (compactDialog === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !compactDialog.applying) {
				compactRequestRef.current += 1;
				setCompactDialog(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [compactDialog]);

	const allSessions = [...createdSessions, ...sessions];
	const selected = allSessions.find((session) => session.id === selectedId) ?? allSessions[0];
	const realSelectedConversation =
		real.selectedConversationId === undefined
			? undefined
			: real.conversations.find((item) => item.id === real.selectedConversationId);
	const title = realMode
		? (realSelectedConversation?.title ?? real.workspace?.title ?? "No conversation")
		: (selected?.title ?? "Refactor the SSE hub");
	const paletteSessions: SessionRow[] = realMode
		? real.conversations
				.filter((item) => !item.hidden)
				.map((item) => ({
					id: item.id,
					title: item.title,
					tone: item.running ? "run" : "idle",
					age: formatConversationAge(item.updatedAt),
					cost: formatConversationCost(item.cost),
					...(item.root ? {} : { child: true }),
				}))
		: allSessions;
	const hiddenCount = realMode ? real.conversations.filter((item) => item.hidden).length : 2;
	const menuConversation =
		sessionMenu === null
			? undefined
			: realMode
				? real.conversations.find((item) => item.id === sessionMenu.id)
				: (() => {
						const item = allSessions.find((session) => session.id === sessionMenu.id);
						return item === undefined
							? undefined
							: { id: item.id, title: item.title, running: item.tone === "run" };
					})();

	const activeSessionId = realMode ? (real.selectedConversationId ?? "") : selectedId;
	const lastSessionIdRef = useRef(activeSessionId);
	useEffect(() => {
		if (lastSessionIdRef.current === activeSessionId) return;
		const previous = lastSessionIdRef.current;
		lastSessionIdRef.current = activeSessionId;
		// Loading the first restored conversation is not a session switch: a /inspector link stays open.
		if (previous === "") return;
		setInspectorOpen(false);
	}, [activeSessionId]);

	const openSessionMenu = (id: string, button: HTMLButtonElement): void => {
		const rect = button.getBoundingClientRect();
		setSessionMenu({
			id,
			x: Math.max(8, Math.min(rect.left, window.innerWidth - 252)),
			y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 220)),
		});
	};

	const startRename = (conversation: { id: string; title: string }): void => {
		setSessionMenu(null);
		setPaletteOpen(false);
		renameDoneRef.current = false;
		setRenaming({ id: conversation.id, value: conversation.title });
	};

	const commitRename = (id: string, value: string): void => {
		if (renameDoneRef.current) return;
		renameDoneRef.current = true;
		const trimmed = value.trim();
		const original = real.conversations.find((item) => item.id === id)?.title;
		setRenaming(null);
		if (trimmed !== "" && trimmed === original) return;
		void real.renameConversation(id, trimmed);
	};

	const cancelRename = (): void => {
		renameDoneRef.current = true;
		setRenaming(null);
	};

	const openCompact = (conversationId: string): void => {
		setSessionMenu(null);
		setPaletteOpen(false);
		if (!realMode) return;
		const request = ++compactRequestRef.current;
		setCompactDialog({ conversationId, loading: true, applying: false });
		void real.compactPreview(conversationId).then(
			(preview) => {
				if (request !== compactRequestRef.current) return;
				setCompactDialog((current) =>
					current !== null && current.conversationId === conversationId
						? { ...current, loading: false, preview }
						: current,
				);
			},
			(caught: unknown) => {
				if (request !== compactRequestRef.current) return;
				setCompactDialog((current) =>
					current !== null && current.conversationId === conversationId
						? { ...current, loading: false, error: errorSentence(caught) }
						: current,
				);
			},
		);
	};

	const closeCompact = (): void => {
		compactRequestRef.current += 1;
		setCompactDialog(null);
	};

	const confirmCompact = async (): Promise<void> => {
		const current = compactDialog;
		if (current === null || current.applying || current.preview === undefined) return;
		setCompactDialog({ ...current, applying: true, error: undefined });
		try {
			await real.compactConversation(current.conversationId);
			setCompactDialog((now) =>
				now !== null && now.conversationId === current.conversationId ? null : now,
			);
		} catch (caught) {
			setCompactDialog((now) =>
				now !== null && now.conversationId === current.conversationId
					? { ...now, applying: false, error: errorSentence(caught) }
					: now,
			);
		}
	};

	const startNewSession = async (): Promise<void> => {
		setPaletteOpen(false);
		setInspectorOpen(false);
		if (realMode) {
			const created = await real.newConversation();
			if (created) {
				setText("");
				setFocusSignal((value) => value + 1);
			}
			return;
		}
		const id = `new-${nextSessionId.current}`;
		nextSessionId.current += 1;
		setCreatedSessions((list) => [
			{ id, title: "New session", tone: "idle", age: "now", cost: "$0.00" },
			...list,
		]);
		setSelectedId(id);
		setEntries([]);
		setText("");
	};

	const sendPreview = (words: string): void => {
		setEntries((previous) => [
			...previous,
			{ kind: "user", id: `local-${previous.length + 1}`, text: words },
		]);
		setText("");
	};

	const selectConversation = (id: string): void => {
		setPaletteOpen(false);
		setInspectorOpen(false);
		if (realMode) {
			real.selectConversation(id);
		} else {
			setSelectedId(id);
		}
	};

	const hideConversation = (conversationId: string, hidden: boolean): void => {
		setSessionMenu(null);
		setPaletteOpen(false);
		if (realMode) void real.hideConversation(conversationId, hidden);
	};

	const forkConversation = (at: string): void => {
		if (realMode) void real.forkConversation(at);
	};

	const submitComposer = async (mode: QueuedMode | null): Promise<void> => {
		if (!realMode) {
			const words = text.trim();
			if (words === "") return;
			sendPreview(words);
			return;
		}
		if (composerSendingRef.current) return;
		composerSendingRef.current = true;
		setComposerSending(true);
		try {
			await real.sendMessage(real.composerText.trim(), mode);
		} catch {
			// The hook already kept the text and showed the gateway sentence.
		} finally {
			composerSendingRef.current = false;
			setComposerSending(false);
			composerInputRef.current?.focus();
		}
	};

	const stopRun = async (conversationId: string | undefined): Promise<void> => {
		if (!realMode) return;
		if (conversationId !== undefined) {
			setSessionMenu(null);
			setPaletteOpen(false);
			await real.abortConversation(conversationId);
			return;
		}
		if (composerAbortingRef.current) return;
		composerAbortingRef.current = true;
		setComposerAborting(true);
		try {
			await real.abortConversation();
		} finally {
			composerAbortingRef.current = false;
			setComposerAborting(false);
			composerInputRef.current?.focus();
		}
	};

	const openConnectGateway = (): void => {
		if (!multiGateway) return;
		if (gatewayStore.gateways.length === 0) {
			void navigation.open({ kind: "onboarding" });
			return;
		}
		requestNewGateway();
		void navigation.open({ kind: "gateways" });
	};

	const previewConversations: CommandConversation[] = allSessions.map((session) => ({
		id: session.id,
		title: session.title,
		running: session.tone === "run",
		hidden: false,
	}));
	const previewCan: CommandCan = {
		create: true,
		fork: true,
		hide: true,
		rename: true,
	};
	const commandEnv: ConsoleCommandEnv = {
		realMode,
		shortcutsEnabled: shortcutsOn,
		navigate: (target) => {
			setPaletteOpen(false);
			void navigation.open(target);
		},
		togglePalette: () => setPaletteOpen((value) => !value),
		toggleShortcuts: () => {
			setPaletteOpen(false);
			onToggleShortcuts();
		},
		toggleInspector: () => setInspectorOpen((value) => !value),
		toggleTheme: onToggleTheme,
		connectGateway: openConnectGateway,
		selectedConversationId: realMode ? real.selectedConversationId : selectedId,
		conversations: realMode ? real.conversations : previewConversations,
		can: realMode ? real.pins.can : previewCan,
		renamingId: renaming?.id,
		compactOpen: compactDialog !== null,
		compactCanConfirm:
			compactDialog !== null &&
			!compactDialog.loading &&
			compactDialog.preview !== undefined &&
			!compactDialog.applying,
		compactApplying: compactDialog?.applying === true,
		newSession: startNewSession,
		selectConversation,
		startRename,
		commitRename,
		compact: openCompact,
		confirmCompact,
		cancelCompact: closeCompact,
		hideConversation,
		forkConversation,
		stopRun,
		copyText: async (words: string) => {
			await copyText(words);
		},
		composer: {
			realMode,
			text: realMode ? real.composerText : text,
			attachments: realMode ? real.attachments : [],
			blocked: realMode ? real.composerBlocked : null,
			sending: realMode ? composerSending : false,
			aborting: composerAborting,
			running: realMode ? real.running : false,
			steerable: realMode ? real.steerable : false,
			pins: realMode ? real.pins : undefined,
			chips: realMode ? real.composerChips : undefined,
			send: submitComposer,
			attach: () => {
				if (realMode) composerFileInputRef.current?.click();
			},
			upload: (files) => {
				if (realMode) real.attachFiles(files);
			},
			togglePicker: (next) => setPicker((value) => (value === next ? null : next)),
			closePicker: () => setPicker(null),
			setModel: (provider, modelId) => {
				if (!realMode) {
					if (modelId !== undefined && modelId !== "") setModel(modelId);
					return;
				}
				const change: ConversationAgentChange = {};
				if (provider !== undefined) change.provider = provider;
				if (modelId !== undefined) change.modelId = modelId;
				void real.setConversationAgent(change);
			},
			setAgent: (definition) => {
				if (!realMode) {
					if (definition !== undefined && definition !== "") setAgent(definition);
					return;
				}
				const change: ConversationAgentChange = {};
				if (definition !== undefined) change.definition = definition;
				void real.setConversationAgent(change);
			},
			setEffort: (thinkingLevel) => {
				if (!realMode) {
					if (thinkingLevel !== undefined && thinkingLevel !== "") {
						setEffort(thinkingLevel);
					}
					return;
				}
				const change: ConversationAgentChange = {};
				if (thinkingLevel !== undefined) change.thinkingLevel = thinkingLevel;
				void real.setConversationAgent(change);
			},
			resetPins: () => {
				if (!realMode) {
					setAgent("general");
					setModel("sonnet-4.5");
					setEffort("medium");
					return;
				}
				void real.setConversationAgent({
					provider: "",
					modelId: "",
					thinkingLevel: "",
					definition: "",
				});
			},
		},
	};
	const commands = createCommandRegistry(createConsoleCommands(commandEnv));
	const commandsRef = useRef(commands);
	commandsRef.current = commands;

	useEffect(
		() => installDesktopShortcuts(() => commandsRef.current, capabilities, input),
		[capabilities, input],
	);

	return {
		realMode,
		real,
		gateway,
		gatewayStore,
		gatewayState,
		multiGateway,
		shortcutsOn,
		entries,
		setEntries,
		selectedId,
		selected,
		allSessions,
		title,
		paletteSessions,
		hiddenCount,
		menuConversation,
		inspectorOpen,
		setInspectorOpen,
		paletteOpen,
		setPaletteOpen,
		selectedIdState: selectedId,
		agent,
		model,
		effort,
		text,
		setText,
		picker,
		setPicker,
		focusSignal,
		composerInputRef,
		composerFileInputRef,
		composerSending,
		composerAborting,
		switcherOpen,
		setSwitcherOpen,
		workspaceMenuOpen,
		setWorkspaceMenuOpen,
		showHidden,
		setShowHidden,
		sessionMenu,
		setSessionMenu,
		renaming,
		setRenaming,
		compactDialog,
		startRename,
		commitRename,
		cancelRename,
		openCompact,
		closeCompact,
		confirmCompact,
		startNewSession,
		selectConversation,
		hideConversation,
		forkConversation,
		submitComposer,
		stopRun,
		openSessionMenu,
		openConnectGateway,
		commands,
		commandsRef,
		groupConversations,
	};
}

export type ConsoleController = ReturnType<typeof useConsoleController>;
