import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, type ReactElement } from "react";
import { gatewayHost, type SavedGateways } from "../../../mobileGateway";
import { MobileGatewaySetupStory, MobileGatewaysStory } from "../../../storybook/mobileHarness";
import { defaultSavedGateways, HOME, LAB } from "../../../storybook/mobileFixture";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";

/**
 * Native mobile app gateway screens. These run on the bundled Tauri page only:
 * compact layout, touch input and the mobile host. The story surface pins those
 * three toolbar axes and leaves light/dark switchable. Data comes from the shared
 * mobile fixture and the real screens mounted through the mobile harness.
 */

const TYPO = "https://typo.example.ts.net";
const HOME_HOST = gatewayHost(HOME);
const LAB_HOST = gatewayHost(LAB);
const EMPTY_SAVED: SavedGateways = { gateways: [], active: null };
const ONE_HOME_SAVED: SavedGateways = {
	gateways: [{ origin: HOME, name: "" }],
	active: HOME,
};
const LIST_READ_ERROR = "cannot read mobile-gateway.json: expected value";
const HOME_ROW = `saved-gateway-${HOME_HOST}`;
const LAB_ROW = `saved-gateway-${LAB_HOST}`;
const LAB_EDIT = `edit-gateway-${LAB_HOST}`;

type ProbeOutcome = "online" | "offline" | "pending";

interface NativeControls {
	listRead?: "pending" | { readonly error: string } | undefined;
	probes?: Record<string, readonly ProbeOutcome[]> | undefined;
}

interface NativeInternals {
	invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

interface NativeWindow {
	__TAURI_INTERNALS__?: NativeInternals;
}

const PENDING_PROBES: Record<string, readonly ProbeOutcome[]> = {
	[HOME]: ["pending"],
	[LAB]: ["pending"],
};

const CONNECTING_PROBES: Record<string, readonly ProbeOutcome[]> = {
	[HOME]: ["online"],
	[LAB]: ["online", "pending"],
};

/**
 * Add story-only native behaviour on top of the shared mobile fixture: a held
 * saved-list read, scripted probe answers or a read error. Everything else goes
 * through the real harness and screens. Restores guard against clobbering a
 * newer story installation when Storybook switches stories.
 */
function installNativeControls(controls: NativeControls | undefined): () => void {
	if (controls === undefined) return () => undefined;
	const restores: Array<() => void> = [];
	const nativeWindow = window as unknown as NativeWindow;
	const readMode = controls.listRead;
	if (readMode !== undefined) {
		const internals = nativeWindow.__TAURI_INTERNALS__;
		if (internals === undefined) throw new Error("the mobile native fixture is not installed");
		const originalInvoke = internals.invoke;
		const patchedInvoke = async (
			command: string,
			args?: Record<string, unknown>,
		): Promise<unknown> => {
			if (command === "mobile_gateway_list") {
				if (readMode === "pending") return new Promise<never>(() => undefined);
				throw new Error(readMode.error);
			}
			return originalInvoke.call(internals, command, args);
		};
		internals.invoke = patchedInvoke;
		restores.push(() => {
			if (internals.invoke === patchedInvoke) internals.invoke = originalInvoke;
		});
	}
	const probes = controls.probes;
	if (probes !== undefined) {
		const originalFetch = window.fetch;
		const counts = new Map<string, number>();
		const patchedFetch = async (
			input: RequestInfo | URL,
			init?: RequestInit,
		): Promise<Response> => {
			const url =
				typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const origin = new URL(url).origin;
			const rules = probes[origin];
			if (rules === undefined || rules.length === 0) return originalFetch(input, init);
			const seen = counts.get(origin) ?? 0;
			counts.set(origin, seen + 1);
			const outcome = rules[Math.min(seen, rules.length - 1)] ?? "online";
			if (outcome === "pending") return new Promise<Response>(() => undefined);
			if (outcome === "offline") throw new TypeError("Failed to fetch");
			return new Response("{}", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		window.fetch = patchedFetch;
		restores.push(() => {
			if (window.fetch === patchedFetch) window.fetch = originalFetch;
		});
	}
	if (typeof readMode === "object") {
		// The real screen logs a saved-list read failure with console.error. Keep
		// the console clean for this intentional error fixture.
		const originalError = console.error;
		const patchedError = (...args: unknown[]): void => {
			if (args[0] === "acornd: could not read the saved gateways") return;
			originalError(...args);
		};
		console.error = patchedError;
		restores.push(() => {
			if (console.error === patchedError) console.error = originalError;
		});
	}
	return () => {
		for (let index = restores.length - 1; index >= 0; index -= 1) restores[index]?.();
	};
}

function NativeMobileStory({
	controls,
	children,
}: {
	controls?: NativeControls | undefined;
	children: ReactElement;
}) {
	const restoreRef = useRef<(() => void) | null>(null);
	if (restoreRef.current === null) restoreRef.current = installNativeControls(controls);
	useEffect(() => {
		const restore = restoreRef.current;
		return () => {
			restore?.();
			if (restoreRef.current === restore) restoreRef.current = null;
		};
	}, []);
	return children;
}

function mobileParameters(saved: SavedGateways, down?: readonly string[]) {
	return {
		storybook: {
			fixture: "test-defaults",
			route: "/",
			mobile: {
				list: saved,
				...(down === undefined ? {} : { down: [...down] }),
			},
		},
	};
}

function setupRender(controls?: NativeControls | undefined): () => ReactElement {
	return () => (
		<NativeMobileStory controls={controls}>
			<MobileGatewaySetupStory />
		</NativeMobileStory>
	);
}

function gatewaysRender(
	saved: SavedGateways,
	controls?: NativeControls | undefined,
): () => ReactElement {
	return () => (
		<NativeMobileStory controls={controls}>
			<MobileGatewaysStory saved={saved} />
		</NativeMobileStory>
	);
}

function waitForCondition(probe: () => boolean, message: string, timeoutMs = 4000): Promise<void> {
	const started = Date.now();
	return new Promise((resolve, reject) => {
		const tick = (): void => {
			if (probe()) {
				resolve();
				return;
			}
			if (Date.now() - started > timeoutMs) {
				reject(new Error(message));
				return;
			}
			window.setTimeout(tick, 10);
		};
		tick();
	});
}

function flush(): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(() => resolve(), 0);
	});
}

function bodyText(): string {
	return (document.body.textContent ?? "").replace(/\s+/g, " ");
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function fillTestId(testId: string, value: string): Promise<void> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement)) {
		throw new Error(`data-testid="${testId}" is not an input`);
	}
	setInputValue(element, value);
	await flush();
}

async function fillById(id: string, value: string): Promise<void> {
	const element = document.getElementById(id);
	if (!(element instanceof HTMLInputElement)) throw new Error(`#${id} is not an input`);
	setInputValue(element, value);
	await flush();
}

function blurActiveElement(): void {
	if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

async function waitForText(text: string): Promise<void> {
	await waitForCondition(() => bodyText().includes(text), `body text did not show "${text}"`);
}

async function waitForTestIdText(testId: string, text: string): Promise<void> {
	await waitForCondition(
		() => (findTestId(testId)?.textContent ?? "").includes(text),
		`data-testid="${testId}" did not show "${text}"`,
	);
}

async function waitForSaveDisabled(): Promise<void> {
	await waitForCondition(() => {
		const save = findTestId("gateway-save");
		return save instanceof HTMLButtonElement && save.disabled;
	}, "Save was not disabled");
}

async function waitForSaveEnabled(): Promise<void> {
	await waitForCondition(() => {
		const save = findTestId("gateway-save");
		return save instanceof HTMLButtonElement && !save.disabled;
	}, "Save did not enable");
}

async function openLabDetail(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await clickTestId(LAB_EDIT);
	await waitForTestId("gateway-detail");
	await waitForTestIdText("gateway-detail", "online");
}

async function playSetupChecking(): Promise<void> {
	await waitForTestId("mobile-gateway-opening");
	await waitForText("Opening acornd");
	await waitForText("Checking this device…");
}

async function playSetupOpening(): Promise<void> {
	await waitForTestId("mobile-gateway-opening");
	await waitForText(`Connecting to ${HOME_HOST}…`);
}

async function playSetupForm(): Promise<void> {
	await waitForTestId("mobile-gateway-setup");
	await waitForText("Connect to an install");
}

async function playSetupInvalidAddress(): Promise<void> {
	await waitForTestId("mobile-gateway-setup");
	await fillTestId("mobile-gateway-address", `http://${HOME_HOST}`);
	await clickTestId("mobile-gateway-submit");
	await waitForTestIdText("mobile-gateway-error", "Gateway address must use https://");
}

async function playFirstConnectUnreachable(): Promise<void> {
	await waitForTestId("mobile-gateway-setup");
	await fillTestId("mobile-gateway-address", HOME);
	await clickTestId("mobile-gateway-submit");
	await waitForTestIdText(
		"mobile-gateway-unreachable-error",
		`Could not reach ${HOME}. Check the connection, then try again.`,
	);
	await waitForTestIdText("mobile-gateway-retry", "Try again");
	await waitForTestIdText("mobile-gateway-change", "Change gateway");
}

async function playSavedGatewayUnreachable(): Promise<void> {
	await waitForTestIdText(
		"mobile-gateway-unreachable-error",
		`Could not reach ${HOME}. Check the connection, then try again.`,
	);
	await waitForTestIdText("mobile-gateway-retry", "Try again");
	await waitForTestIdText("mobile-gateway-change", "Gateways");
}

async function playSavedListReadError(): Promise<void> {
	await waitForTestId("mobile-gateway-setup");
	await waitForTestIdText(
		"mobile-gateway-error",
		`Could not read the saved gateways: ${LIST_READ_ERROR}`,
	);
}

async function playListChecking(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(HOME_ROW, "checking…");
	await waitForTestIdText(LAB_ROW, `checking… · ${LAB_HOST}`);
}

async function playListConnecting(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(HOME_ROW, "connected");
	await waitForTestIdText(LAB_ROW, `online · ${LAB_HOST}`);
	await clickTestId(LAB_ROW);
	await waitForTestIdText(LAB_ROW, `connecting… · ${LAB_HOST}`);
}

async function playListOnline(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(HOME_ROW, "connected");
	await waitForTestIdText(HOME_ROW, "active");
	await waitForTestIdText(LAB_ROW, `online · ${LAB_HOST}`);
}

async function playListOffline(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(HOME_ROW, "connected");
	await waitForTestIdText(HOME_ROW, "active");
	await waitForTestIdText(LAB_ROW, `offline · ${LAB_HOST}`);
}

async function playListActive(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(HOME_ROW, "connected");
	await waitForTestIdText(HOME_ROW, "active");
}

async function playSwitchFailure(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await waitForTestIdText(LAB_ROW, `offline · ${LAB_HOST}`);
	await clickTestId(LAB_ROW);
	await waitForTestIdText("gateway-switch-error", `No answer from ${LAB_HOST}`);
	await waitForTestIdText("gateway-switch-error", "Try again");
}

async function playDetails(): Promise<void> {
	await openLabDetail();
	await waitForSaveDisabled();
	await waitForText("Check");
	await waitForText("Switch");
	await waitForText("Forget gateway");
}

async function playDetailsEdit(): Promise<void> {
	await openLabDetail();
	await fillById("saved-gateway-name", "Home lab");
	await waitForSaveEnabled();
	blurActiveElement();
}

async function playDetailsSaved(): Promise<void> {
	await openLabDetail();
	await fillById("saved-gateway-name", "Home lab");
	await waitForSaveEnabled();
	await clickTestId("gateway-save");
	await waitForCondition(() => {
		const title = document.querySelector(".mtitle")?.textContent ?? "";
		return (
			title === "Home lab" &&
			bodyText().includes("Saved") &&
			findTestId("gateway-save") instanceof HTMLButtonElement &&
			(findTestId("gateway-save") as HTMLButtonElement).disabled
		);
	}, "saved note, title and disabled Save did not appear");
	blurActiveElement();
}

async function playDetailsSaveError(): Promise<void> {
	await openLabDetail();
	await fillById("saved-gateway-address", TYPO);
	await waitForSaveEnabled();
	await clickTestId("gateway-save");
	await waitForTestIdText("gateway-save-error", "No answer from this address");
	blurActiveElement();
}

async function playDetailsCheck(): Promise<void> {
	await openLabDetail();
	await clickTestId("gateway-check");
	await waitForCondition(() => {
		const check = findTestId("gateway-check");
		return (
			check instanceof HTMLButtonElement &&
			check.disabled &&
			(findTestId("gateway-detail")?.textContent ?? "").includes("checking…")
		);
	}, "checking… and disabled Check did not appear");
}

async function playForgetSheet(): Promise<void> {
	await openLabDetail();
	await clickTestId("gateway-forget");
	await waitForTestId("gateway-forget-sheet");
	await waitForTestIdText("gateway-forget-sheet", "Forget lab?");
	await waitForTestIdText("gateway-forget-sheet", "Removes it from this list.");
	await waitForTestId("gateway-forget-confirm");
}

async function playConnectSheetError(): Promise<void> {
	await waitForTestId("mobile-gateways");
	await clickTestId("connect-gateway");
	await waitForTestId("gateway-connect-sheet");
	await fillById("connect-gateway-address", TYPO);
	await clickTestId("gateway-connect-submit");
	await waitForTestIdText("gateway-connect-error", "No answer from this address");
}

const meta = {
	title: "Screens/MobileApp/Gateways",
	parameters: {
		layout: "fullscreen",
		docs: {
			disable: true,
			description: {
				component:
					"Native mobile app gateway screens mounted through the mobile harness. The native app surface is compact, touch and mobile-host only; the toolbar switches light and dark.",
			},
		},
	},
	globals: { layout: "compact", input: "touch", host: "mobile" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const SetupChecking: Story = {
	name: "Setup: Checking — Checking this device…",
	parameters: mobileParameters(defaultSavedGateways),
	render: setupRender({ listRead: "pending" }),
	play: playSetupChecking,
};

export const SetupOpening: Story = {
	name: "Setup: Opening — Connecting to acorn.example.ts.net…",
	parameters: mobileParameters(defaultSavedGateways),
	render: setupRender({ probes: PENDING_PROBES }),
	play: playSetupOpening,
};

export const SetupForm: Story = {
	name: "Setup: Form — Connect to an install",
	parameters: mobileParameters(EMPTY_SAVED),
	render: setupRender(),
	play: playSetupForm,
};

export const SetupInvalidAddress: Story = {
	name: "Setup: Invalid address — Gateway address must use https://",
	parameters: mobileParameters(EMPTY_SAVED),
	render: setupRender(),
	play: playSetupInvalidAddress,
};

export const SetupUnreachable: Story = {
	name: "Setup: First connect unreachable — Try again and Change gateway",
	parameters: mobileParameters(EMPTY_SAVED, [HOME]),
	render: setupRender(),
	play: playFirstConnectUnreachable,
};

export const SavedGatewayUnreachable: Story = {
	name: "Saved gateway: Unreachable — Try again and Gateways",
	parameters: mobileParameters(defaultSavedGateways, [HOME]),
	render: setupRender(),
	play: playSavedGatewayUnreachable,
};

export const SavedListReadError: Story = {
	name: "Saved list: Read error — Could not read the saved gateways",
	parameters: mobileParameters(defaultSavedGateways),
	render: setupRender({ listRead: { error: LIST_READ_ERROR } }),
	play: playSavedListReadError,
};

export const ListChecking: Story = {
	name: "Saved list: Checking — checking… rows",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways, { probes: PENDING_PROBES }),
	play: playListChecking,
};

export const ListConnecting: Story = {
	name: "Saved list: Connecting — lab connecting…",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways, { probes: CONNECTING_PROBES }),
	play: playListConnecting,
};

export const ListOnline: Story = {
	name: "Saved list: Online — Home active, lab online",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways),
	play: playListOnline,
};

export const ListOffline: Story = {
	name: "Saved list: Offline — lab offline",
	parameters: mobileParameters(defaultSavedGateways, [LAB]),
	render: gatewaysRender(defaultSavedGateways),
	play: playListOffline,
};

export const ListActive: Story = {
	name: "Saved list: Active — Home connected, active tag",
	parameters: mobileParameters(ONE_HOME_SAVED),
	render: gatewaysRender(ONE_HOME_SAVED),
	play: playListActive,
};

export const SwitchFailure: Story = {
	name: "Switch failure: No answer from lab.example.ts.net, Try again",
	parameters: mobileParameters(defaultSavedGateways, [LAB]),
	render: gatewaysRender(defaultSavedGateways),
	play: playSwitchFailure,
};

export const Details: Story = {
	name: "Details: Lab online, Save disabled",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways),
	play: playDetails,
};

export const DetailsEdit: Story = {
	name: "Details: Edit — name changed, Save enabled",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways),
	play: playDetailsEdit,
};

export const DetailsSaved: Story = {
	name: "Details: Saved — Saved note, Save disabled",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways),
	play: playDetailsSaved,
};

export const DetailsSaveError: Story = {
	name: "Details: Save error — No answer from this address",
	parameters: mobileParameters(defaultSavedGateways, [TYPO]),
	render: gatewaysRender(defaultSavedGateways),
	play: playDetailsSaveError,
};

export const DetailsCheck: Story = {
	name: "Details: Check — checking…, Check disabled",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways, { probes: CONNECTING_PROBES }),
	play: playDetailsCheck,
};

export const ForgetSheet: Story = {
	name: "Forget sheet: Forget lab?",
	parameters: mobileParameters(defaultSavedGateways),
	render: gatewaysRender(defaultSavedGateways),
	play: playForgetSheet,
};

export const ConnectSheetError: Story = {
	name: "Connect sheet error: No answer from this address",
	parameters: mobileParameters(defaultSavedGateways, [TYPO]),
	render: gatewaysRender(defaultSavedGateways),
	play: playConnectSheetError,
};
