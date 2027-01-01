import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
	desktopBridge,
	isTauriAssetLocation,
	isTauriMobileHost,
	isTauriRuntime,
	shouldShowMobileSetup,
} from "./bridge";
import type { HostCapabilities, InputCapabilities, LayoutMode } from "./bridge";
import { defaultHostCapabilities, defaultInputCapabilities } from "./capabilities";
import {
	parseRouteTarget,
	routeFromDeepLink,
	routeTargetToPath,
	routeTargetToWindow,
	withBasePath,
	withoutBasePath,
	type NavigationHost,
	type RouteTarget,
} from "./routes";
import { readStoredRoute, rememberRoute } from "./navigationState";
import { closeTopCloser, setBackGuardEnabled } from "./backStack";
import { shortcutsEnabled, touchTargetsFor } from "./commands";
import { ShortcutsSheet } from "./components/ShortcutsSheet";
import { Runs } from "./views/Runs";
import { Settings } from "./views/Settings";
import { Workspaces } from "./views/Workspaces";
import { Gateways } from "./views/Gateways";
import { Onboarding } from "./views/Onboarding";
import type { OnboardingStep } from "./onboardingData";
import { Gallery } from "./Gallery";
import { WebSessionGate } from "./views/WebSessionGate";
import { StepUpDialog } from "./components/StepUpDialog";
import { MobileGatewaySetup } from "./views/MobileGatewaySetup";
import { WideShell } from "./shells/WideShell";
import { CompactShell } from "./shells/CompactShell";
import { useConsoleController } from "./consoleController";
import { activeGateway, useGatewayStore } from "./gateways";
import { useThemePreference, type ThemePreference } from "./preferences";
import { useUpdates } from "./useUpdates";
import { ReleasePage } from "./views/ReleaseScreen";
import { SettingsCacheProvider } from "./settings/settingsCache";
import { installFocusedFieldVisibility } from "./lib/keyboard";

function onboardingStepOf(value: string | undefined): OnboardingStep | undefined {
	if (
		value === "connect" ||
		value === "claim" ||
		value === "remote" ||
		value === "provider" ||
		value === "models"
	) {
		return value;
	}
	return undefined;
}

function onboardingRouteInLocation(): boolean {
	const path = withoutBasePath(window.location.pathname, import.meta.env.BASE_URL ?? "/");
	const target = parseRouteTarget(`${path}${window.location.search}`);
	return target?.kind === "onboarding";
}

function viewForLocation(kind: "preview" | "tauri" | "web"): string {
	const search = new URLSearchParams(window.location.search);
	const queryView = search.get("view");
	if (kind !== "web") return queryView ?? "";
	if (queryView !== null) return queryView;
	const path = withoutBasePath(window.location.pathname, import.meta.env.BASE_URL ?? "/");
	const target = parseRouteTarget(`${path}${window.location.search}`);
	if (target === null) return "";
	switch (target.kind) {
		case "settings":
			return "settings";
		case "workspaces":
		case "workspace":
			return "workspaces";
		case "runs":
			return "runs";
		case "gateways":
			return "gateways";
		case "update":
			return "update";
		case "console":
		case "sessions":
		case "inspector":
		case "onboarding":
			return "";
		default: {
			const unreachable: never = target;
			return unreachable;
		}
	}
}

function routeForView(view: string): RouteTarget {
	switch (view) {
		case "settings":
			return { kind: "settings" };
		case "workspaces":
			return { kind: "workspaces" };
		case "runs":
			return { kind: "runs" };
		case "gateways":
			return { kind: "gateways" };
		case "update":
			return { kind: "update" };
		case "onboarding":
			return { kind: "onboarding" };
		default:
			return { kind: "console" };
	}
}

function initialRoute(
	kind: "preview" | "tauri" | "web",
	view: string,
	options: { gatewayId?: string | undefined; useStored?: boolean | undefined } = {},
): RouteTarget {
	const useStored = options.useStored !== false;
	if (kind === "web") {
		const path = withoutBasePath(window.location.pathname, import.meta.env.BASE_URL ?? "/");
		const parsed = parseRouteTarget(`${path}${window.location.search}`);
		if (parsed !== null) return parsed;
	}
	const path = withoutBasePath(window.location.pathname, import.meta.env.BASE_URL ?? "/");
	if (path !== "/") {
		const parsed = parseRouteTarget(`${path}${window.location.search}`);
		if (parsed !== null) return parsed;
	}
	if (view === "update") {
		const tag = new URLSearchParams(window.location.search).get("tag") ?? "";
		return tag === "" ? { kind: "update" } : { kind: "update", tag };
	}
	if (view !== "" && view !== "console") return routeForView(view);
	if (useStored && kind !== "web") {
		const stored =
			options.gatewayId !== undefined && options.gatewayId !== ""
				? readStoredRoute(options.gatewayId)
				: readStoredRoute();
		if (stored !== null) return stored;
	}
	return routeForView(view);
}

function viewForRoute(target: RouteTarget): string {
	switch (target.kind) {
		case "settings":
			return "settings";
		case "workspaces":
		case "workspace":
			return "workspaces";
		case "runs":
			return "runs";
		case "gateways":
			return "gateways";
		case "update":
			return "update";
		case "onboarding":
			return "onboarding";
		case "console":
		case "sessions":
		case "inspector":
			return "";
		default: {
			const unreachable: never = target;
			return unreachable;
		}
	}
}

function sameTarget(left: RouteTarget, right: RouteTarget): boolean {
	if (left.kind !== right.kind) return false;
	if (left.kind === "settings" && right.kind === "settings") {
		return (left.pane ?? "") === (right.pane ?? "") && left.provider === right.provider;
	}
	if (left.kind === "update" && right.kind === "update") {
		return (left.tag ?? "") === (right.tag ?? "");
	}
	if (left.kind === "workspace" && right.kind === "workspace") {
		return left.workspace === right.workspace;
	}
	if (left.kind === "onboarding" && right.kind === "onboarding") {
		return (left.step ?? "") === (right.step ?? "");
	}
	return true;
}

export function App() {
	const bridgeKind = desktopBridge().kind;
	const themePreference = useThemePreference();
	useEffect(() => {
		if (bridgeKind !== "web") return;
		if (document.fonts !== undefined) {
			void document.fonts.ready.then(() => {
				document.documentElement.dataset.ready = "1";
			});
		} else {
			document.documentElement.dataset.ready = "1";
		}
	}, [bridgeKind]);
	if (bridgeKind === "web") {
		return (
			<>
				<WebSessionGate>
					<AppBody themePreference={themePreference} />
				</WebSessionGate>
				<StepUpDialog />
			</>
		);
	}
	if (
		shouldShowMobileSetup({
			tauri: isTauriRuntime(),
			mobile: isTauriRuntime() && isTauriMobileHost(window.location),
			asset: isTauriAssetLocation(window.location),
		})
	) {
		return (
			<>
				<MobileGatewaySetup />
				<StepUpDialog />
			</>
		);
	}
	return (
		<>
			<AppBody themePreference={themePreference} />
			<StepUpDialog />
		</>
	);
}

function AppBody({ themePreference }: { themePreference: ThemePreference }) {
	const theme = themePreference.theme;
	const toggleTheme = themePreference.toggleTheme;
	const params = new URLSearchParams(window.location.search);
	const bridgeKind = desktopBridge().kind;
	const initialGatewayId = desktopBridge().gateways.read().activeId;
	const [view, setView] = useState<string>(() => viewForLocation(desktopBridge().kind));
	const [shortcutsOpen, setShortcutsOpen] = useState(() => params.get("shortcuts") === "1");
	const [capabilities, setCapabilities] = useState<HostCapabilities>(() =>
		defaultHostCapabilities(desktopBridge().kind === "web" ? "web" : "desktop"),
	);
	const [input, setInput] = useState<InputCapabilities>(() =>
		defaultInputCapabilities(desktopBridge().kind === "web" ? "web" : "desktop"),
	);
	const [layout, setLayout] = useState<LayoutMode>(() => desktopBridge().layoutMode());
	const [fontsReady, setFontsReady] = useState(false);
	const [hostReady, setHostReady] = useState(false);
	const [routeStack, setRouteStack] = useState<RouteTarget[]>(() => {
		const initial = initialRoute(desktopBridge().kind, viewForLocation(desktopBridge().kind), {
			gatewayId: initialGatewayId,
		});
		return initial.kind === "console" ? [initial] : [{ kind: "console" }, initial];
	});
	const routeStackRef = useRef(routeStack);
	routeStackRef.current = routeStack;
	const layoutRef = useRef(layout);
	layoutRef.current = layout;
	const currentRoute = routeStack[routeStack.length - 1] ?? { kind: "console" };
	const currentRouteRef = useRef(currentRoute);
	currentRouteRef.current = currentRoute;
	const shortcutsOn = shortcutsEnabled(capabilities, input);
	const initialInspectorOpen =
		initialRoute(desktopBridge().kind, viewForLocation(desktopBridge().kind), {
			gatewayId: initialGatewayId,
		}).kind === "inspector";

	const navigation = useMemo<NavigationHost>(() => {
		const bridge = desktopBridge();
		const updateStack = (next: RouteTarget[]): void => {
			routeStackRef.current = next;
			setRouteStack(next);
			const top = next[next.length - 1] ?? { kind: "console" };
			setView(viewForRoute(top));
		};
		return {
			async open(target: RouteTarget): Promise<void> {
				// A mobile app that keeps the gateway list shows it itself (ADR 0048).
				const openList = bridge.gateways.openList;
				if (target.kind === "gateways" && openList !== undefined) {
					await openList();
					return;
				}
				if (layoutRef.current === "wide") {
					if (bridge.kind === "web") {
						const previous = routeStackRef.current;
						const top = previous[previous.length - 1];
						if (top !== undefined && sameTarget(top, target)) return;
						const next = [...previous, target];
						const path = withBasePath(
							import.meta.env.BASE_URL ?? "/",
							routeTargetToPath(target),
						);
						window.history.pushState({ acorndStack: next }, "", path);
						updateStack(next);
						return;
					}
					const windowName = routeTargetToWindow(target);
					if (windowName !== null) {
						await bridge.openWindow(windowName);
					}
					setRouteStack((previous) => [...previous, target]);
					return;
				}
				const previous = routeStackRef.current;
				const top = previous[previous.length - 1];
				if (top !== undefined && sameTarget(top, target)) return;
				const next = [...previous, target];
				if (bridge.kind === "web") {
					const path = withBasePath(
						import.meta.env.BASE_URL ?? "/",
						routeTargetToPath(target),
					);
					window.history.pushState({ acorndStack: next }, "", path);
				}
				updateStack(next);
				if (typeof window !== "undefined" && bridge.kind === "tauri") {
					window.scrollTo(0, 0);
				}
			},
			async back(): Promise<void> {
				if (layoutRef.current === "wide") {
					if (bridge.kind !== "web") return;
					const previous = routeStackRef.current;
					if (previous.length <= 1) return;
					const state =
						typeof window.history.state === "object" && window.history.state !== null
							? (window.history.state as Record<string, unknown>)
							: {};
					if (state.acorndInitial !== true) {
						window.history.back();
						return;
					}
					const next = previous.slice(0, -1);
					const top = next[next.length - 1] ?? { kind: "console" };
					const path = withBasePath(
						import.meta.env.BASE_URL ?? "/",
						routeTargetToPath(top),
					);
					window.history.replaceState(
						{ ...state, acorndStack: next, acorndInitial: true },
						"",
						path,
					);
					updateStack(next);
					return;
				}
				if (bridge.kind === "web") {
					if (routeStackRef.current.length > 1) window.history.back();
					return;
				}
				const previous = routeStackRef.current;
				if (previous.length <= 1) return;
				updateStack(previous.slice(0, -1));
			},
			current(): RouteTarget | null {
				return routeStackRef.current[routeStackRef.current.length - 1] ?? null;
			},
		};
	}, []);

	const controller = useConsoleController({
		navigation,
		capabilities,
		input,
		initialInspectorOpen,
		onToggleShortcuts: () => setShortcutsOpen((value) => !value),
		onToggleTheme: toggleTheme,
	});
	const gatewayStore = useGatewayStore();
	const gatewayId = activeGateway(gatewayStore)?.id;
	const gatewayIdRef = useRef(gatewayId);
	gatewayIdRef.current = gatewayId;
	const updates = useUpdates(
		currentRoute.kind === "update",
		gatewayId,
		controller.realMode ? controller.real.updateSummary : undefined,
	);

	useEffect(() => installFocusedFieldVisibility(), []);

	useEffect(() => {
		void desktopBridge()
			.initialize()
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		const search = new URLSearchParams(window.location.search);
		const preview =
			search.has("preview") || (desktopBridge().kind !== "web" && !isTauriRuntime());
		document.documentElement.classList.toggle("preview", preview);
		document.documentElement.classList.toggle(
			"preview-fixture",
			desktopBridge().kind === "preview" && window.__ACORND_TEST_BRIDGE__ === undefined,
		);
		if (document.fonts !== undefined) {
			void document.fonts.ready.then(() => setFontsReady(true));
		} else {
			setFontsReady(true);
		}
	}, []);

	useEffect(() => {
		let alive = true;
		const bridge = desktopBridge();
		void bridge
			.capabilities()
			.then(async (value) => {
				if (!alive) return;
				setCapabilities(value);
				try {
					const nextInput = await bridge.inputCapabilities();
					if (alive) setInput(nextInput);
				} catch {
					// The host default remains when live pointer media is unavailable.
				}
				if (alive) setHostReady(true);
			})
			.catch(() => {
				if (alive) setHostReady(true);
			});
		const offLayout = bridge.onLayoutChange((mode) => {
			if (alive) setLayout(mode);
		});
		const offInput = bridge.onInputCapabilitiesChange((value) => {
			if (alive) setInput(value);
		});
		return () => {
			alive = false;
			offLayout();
			offInput();
		};
	}, []);

	useEffect(() => {
		if (fontsReady && hostReady) document.documentElement.dataset.ready = "1";
	}, [fontsReady, hostReady]);

	useEffect(() => {
		const search = new URLSearchParams(window.location.search);
		if (search.get("view") === null && isTauriRuntime()) {
			void desktopBridge()
				.currentWindowLabel()
				.then((label) => {
					if (label !== null && label !== "main") setView(label);
				});
		}
	}, []);

	useEffect(() => {
		if (bridgeKind !== "web") return;
		const state =
			typeof window.history.state === "object" && window.history.state !== null
				? (window.history.state as Record<string, unknown>)
				: {};
		if (!Array.isArray(state.acorndStack)) {
			window.history.replaceState(
				{ ...state, acorndStack: routeStackRef.current, acorndInitial: true },
				"",
				window.location.href,
			);
		}
	}, [bridgeKind]);

	useEffect(() => {
		const onPop = (event: PopStateEvent) => {
			if (desktopBridge().kind === "web") {
				const state = event.state as { acorndStack?: unknown } | null;
				const fromState = Array.isArray(state?.acorndStack)
					? (state.acorndStack as RouteTarget[])
					: null;
				let nextStack: RouteTarget[] | null = fromState;
				if (nextStack === null || nextStack.length === 0) {
					const path = withoutBasePath(
						window.location.pathname,
						import.meta.env.BASE_URL ?? "/",
					);
					const target = parseRouteTarget(`${path}${window.location.search}`);
					const resolved = target ?? { kind: "console" as const };
					nextStack =
						resolved.kind === "console" ? [resolved] : [{ kind: "console" }, resolved];
				}
				routeStackRef.current = nextStack;
				setRouteStack(nextStack);
				const top: RouteTarget = nextStack[nextStack.length - 1] ?? { kind: "console" };
				setView(viewForRoute(top));
				return;
			}
			const nextView = viewForLocation(desktopBridge().kind);
			setView(nextView);
			const target = initialRoute(desktopBridge().kind, nextView);
			const nextStack: RouteTarget[] =
				target.kind === "console" ? [target] : [{ kind: "console" }, target];
			routeStackRef.current = nextStack;
			setRouteStack(nextStack);
		};
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);

	useEffect(() => {
		// Tauri mobile closes sheets through its native back event; a browser history guard would
		// call history.back() as the connect sheet closes and cancel the pending gateway navigation.
		setBackGuardEnabled(bridgeKind === "web" && !isTauriRuntime() && layout === "compact");
		return () => setBackGuardEnabled(false);
	}, [bridgeKind, layout]);

	useEffect(() => {
		let disposed = false;
		let dispose: (() => void) | undefined;
		const bridge = desktopBridge();
		void bridge
			.onBack(() => {
				if (disposed) return;
				if (closeTopCloser()) return;
				void navigation.back();
			})
			.then(
				(cleanup) => {
					if (disposed) {
						void cleanup();
						return;
					}
					dispose = cleanup;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, [navigation]);

	useEffect(() => {
		let disposed = false;
		let dispose: (() => void) | undefined;
		const bridge = desktopBridge();
		void bridge
			.onLifecycle((event) => {
				if (disposed) return;
				if (event.kind === "background") {
					rememberRoute(currentRouteRef.current, gatewayIdRef.current);
					return;
				}
				if (event.kind !== "deep-link") return;
				const target = routeFromDeepLink(event.url);
				if (target === null) return;
				const nextStack: RouteTarget[] =
					target.kind === "console" ? [target] : [{ kind: "console" }, target];
				if (bridge.kind === "web" && typeof window !== "undefined") {
					const path = withBasePath(
						import.meta.env.BASE_URL ?? "/",
						routeTargetToPath(target),
					);
					const current = `${window.location.pathname}${window.location.search}`;
					if (current === path) return;
					window.history.pushState({ acorndStack: nextStack }, "", path);
				}
				routeStackRef.current = nextStack;
				setRouteStack(nextStack);
				setView(viewForRoute(target));
			})
			.then(
				(cleanup) => {
					if (disposed) {
						void cleanup();
						return;
					}
					dispose = cleanup;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, []);

	const appliedRouteRef = useRef("");
	const routeKind = currentRoute.kind;
	const routeWorkspace = currentRoute.kind === "console" ? (currentRoute.workspace ?? "") : "";
	const routeConversation =
		currentRoute.kind === "console" ? (currentRoute.conversation ?? "") : "";
	useEffect(() => {
		if (!controller.realMode) return;
		if (routeKind !== "console") {
			appliedRouteRef.current = "";
			return;
		}
		if (routeWorkspace === "" && routeConversation === "") return;
		const routeKey = `${routeWorkspace}\u0000${routeConversation}`;
		if (appliedRouteRef.current === routeKey) return;
		if (routeWorkspace !== "" && controller.real.workspaceName !== routeWorkspace) {
			if (!controller.real.loadingWorkspace) controller.real.selectWorkspace(routeWorkspace);
			return;
		}
		if (routeConversation !== "") {
			if (!controller.real.conversations.some((item) => item.id === routeConversation)) {
				return;
			}
			if (controller.real.selectedConversationId !== routeConversation) {
				controller.real.selectConversation(routeConversation);
			}
		}
		appliedRouteRef.current = routeKey;
	}, [
		routeKind,
		routeWorkspace,
		routeConversation,
		controller.realMode,
		controller.real.workspaceName,
		controller.real.loadingWorkspace,
		controller.real.conversations,
		controller.real.selectedConversationId,
		controller.real,
	]);

	const routeSavedRef = useRef(false);
	useEffect(() => {
		if (!hostReady || routeSavedRef.current) return;
		routeSavedRef.current = true;
		rememberRoute(currentRouteRef.current, gatewayId);
	}, [hostReady, gatewayId]);

	useEffect(() => {
		if (!shortcutsOn || view === "") return;
		const onKey = (event: KeyboardEvent) => {
			const mod = event.metaKey || event.ctrlKey;
			if (mod && event.key === "/") {
				event.preventDefault();
				setShortcutsOpen((value) => !value);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [shortcutsOn, view]);

	useEffect(() => {
		if (!shortcutsOn) return;
		let disposed = false;
		let dispose: (() => void) | undefined;
		void desktopBridge()
			.onMenuEvent((name) => {
				if (name === "shortcuts") setShortcutsOpen(true);
			})
			.then(
				(fn) => {
					if (disposed) {
						void fn();
						return;
					}
					dispose = fn;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, [shortcutsOn]);

	const closeShortcuts = () => setShortcutsOpen(false);
	const shortcutSheet =
		shortcutsOn && layout === "wide" && shortcutsOpen ? (
			<ShortcutsSheet onClose={closeShortcuts} />
		) : null;
	const visibleView = bridgeKind === "web" && view === "onboarding" ? "" : view;

	const closeWideSettings = (): void => {
		const bridge = desktopBridge();
		if (bridge.kind === "web") {
			void navigation.back();
			return;
		}
		void bridge.closeWindow();
	};

	let content: ReactNode;
	if (currentRoute.kind === "update") {
		const tag = currentRoute.tag ?? "";
		content = (
			<div className="app">
				<ReleasePage
					tag={tag}
					controller={updates}
					onOpenTag={(nextTag) =>
						void navigation.open(
							nextTag === "" ? { kind: "update" } : { kind: "update", tag: nextTag },
						)
					}
					onClose={() => void navigation.open({ kind: "console" })}
				/>
			</div>
		);
	} else if (visibleView === "gallery") {
		content = (
			<>
				<Gallery />
				<button
					type="button"
					className="theme-btn"
					onClick={toggleTheme}
					style={{ position: "fixed", right: 14, bottom: 10 }}
				>
					{theme}
				</button>
			</>
		);
	} else if (
		visibleView === "onboarding" ||
		(currentRoute.kind === "onboarding" &&
			(onboardingRouteInLocation() || bridgeKind === "web" || layout === "compact"))
	) {
		content = (
			<Onboarding
				compact={layout === "compact"}
				touchTargets={touchTargetsFor(input)}
				initialStep={
					currentRoute.kind === "onboarding"
						? onboardingStepOf(currentRoute.step)
						: undefined
				}
			/>
		);
	} else if (layout === "compact") {
		content = (
			<CompactShell
				controller={controller}
				capabilities={capabilities}
				input={input}
				layout={layout}
				navigation={navigation}
				route={currentRoute}
				themeChoice={themePreference.themeChoice}
				onThemeChange={themePreference.setThemeChoice}
			/>
		);
	} else if (visibleView === "settings") {
		content = (
			<>
				<Settings
					initialPane={currentRoute.kind === "settings" ? currentRoute.pane : undefined}
					initialWorkspace={
						currentRoute.kind === "settings" ? currentRoute.workspace : undefined
					}
					themeChoice={themePreference.themeChoice}
					onThemeChange={themePreference.setThemeChoice}
					onOpenUpdate={(tag) =>
						void navigation.open(
							tag === undefined || tag === ""
								? { kind: "update" }
								: { kind: "update", tag },
						)
					}
					onOpenGateways={() => void navigation.open({ kind: "gateways" })}
					onClose={closeWideSettings}
					touchTargets={touchTargetsFor(input)}
				/>
				{shortcutSheet}
			</>
		);
	} else if (visibleView === "workspaces") {
		content = (
			<>
				<Workspaces
					initialWorkspace={
						currentRoute.kind === "workspace" ? currentRoute.workspace : undefined
					}
					capabilities={capabilities}
				/>
				{shortcutSheet}
			</>
		);
	} else if (visibleView === "runs") {
		content = (
			<>
				<Runs />
				{shortcutSheet}
			</>
		);
	} else if (visibleView === "gateways") {
		content = (
			<>
				<Gateways touchTargets={touchTargetsFor(input)} />
				{shortcutSheet}
			</>
		);
	} else {
		content = (
			<>
				<WideShell
					theme={theme}
					onToggleTheme={toggleTheme}
					onToggleShortcuts={() => setShortcutsOpen((value) => !value)}
					navigation={navigation}
					capabilities={capabilities}
					input={input}
					layout={layout}
					controller={controller}
				/>
				{shortcutSheet}
			</>
		);
	}

	return <SettingsCacheProvider>{content}</SettingsCacheProvider>;
}
