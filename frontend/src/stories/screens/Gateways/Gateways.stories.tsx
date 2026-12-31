import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { Gateway, GatewayState } from "../../../bridge";
import { defaultGateways, type FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";

const ROUTE = "/gateways?view=gateways";

const signedInSession = {
	setup: false,
	signedIn: true,
	email: "marcelo@waisman.dev",
};

function cloneGateways(): Gateway[] {
	return defaultGateways.map((gateway) => ({ ...gateway }));
}

function listGateways(): Gateway[] {
	return [
		...cloneGateways(),
		{
			id: "lab",
			name: "lab",
			address: "https://lab.example.ts.net",
			state: "connecting",
		},
		{
			id: "locked",
			name: "locked",
			address: "https://locked.example.ts.net",
			state: "unauthorized",
		},
	];
}

function gatewayFixture(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		gateways: cloneGateways(),
		activeId: "coding",
		session: { ...signedInSession },
		...overrides,
	};
}

function screen(fixture: FakeGatewayOptions = {}) {
	return {
		parameters: {
			storybook: {
				fixture: gatewayFixture(fixture),
				route: ROUTE,
			},
		},
	};
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
		await delay(20);
	}
}

function testIdText(testId: string): string {
	return document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
}

function inputByLabel(label: string): HTMLInputElement | null {
	const inputs = document.querySelectorAll("input");
	for (const input of inputs) {
		if (input.getAttribute("aria-label") === label) return input;
	}
	return null;
}

function fillInput(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function commitInput(input: HTMLInputElement): void {
	input.focus();
	input.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "Enter",
			code: "Enter",
			bubbles: true,
			cancelable: true,
		}),
	);
	input.blur();
}

async function gatewaysReady(): Promise<boolean> {
	const gateways = findTestId("gateways") ?? (await waitForTestId("gateways").catch(() => null));
	if (gateways === null) return false;
	// Let the asynchronous capability lookup settle before looking for multi-gateway controls.
	await delay(30);
	return true;
}

function clickIfPresent(testId: string): boolean {
	const element = findTestId(testId);
	if (element === null) return false;
	element.click();
	return true;
}

async function openConnectForm(): Promise<boolean> {
	if (!(await gatewaysReady())) return false;
	if (!clickIfPresent("connect-gateway")) return false;
	await waitForTestId("gateway-form");
	return true;
}

async function selectMethod(method: "password" | "token" | "passkey"): Promise<boolean> {
	if (!clickIfPresent(`gateway-connect-method-${method}`)) return false;
	await delay(0);
	return true;
}

function fillField(label: string, value: string): boolean {
	const input = inputByLabel(label);
	if (input === null) return false;
	fillInput(input, value);
	return true;
}

const meta = {
	title: "Screens/Gateways",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ListStates: Story = {
	name: "Gateway list: Active, saved, connecting, offline, unauthorized",
	...screen({ gateways: listGateways() }),
};

export const SingleOriginWeb: Story = {
	name: "Single-origin web: Active gateway, no Connect, Replace token or Forget",
	...screen({ gateways: cloneGateways().slice(0, 1) }),
};

export const DetailActive: Story = {
	name: "Gateway detail: Active coding, Check and Forget gateway",
	...screen(),
};

export const DetailSaved: Story = {
	name: "Gateway detail: Saved home selected, Switch and Check",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-home")) return;
		await waitForTestId("gateway-switch");
	},
};

export const DetailOffline: Story = {
	name: "Gateway detail: Studio offline, Check and Forget gateway",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-studio")) return;
		await waitFor(() => testIdText("gateway-row-studio").includes("offline"), "offline detail");
	},
};

// Wide detail commits name and address on blur; compact detail has no edit fields, so these
// plays return when the toolbar switches to compact.

export const EditName: Story = {
	name: "Edit name: coding renamed to work",
	...screen({ addDelayMs: 5 }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		const input = inputByLabel("Gateway name input");
		if (input === null) return;
		fillInput(input, "work");
		commitInput(input);
		await waitFor(() => testIdText("gateway-row-coding").includes("work"), "renamed gateway");
	},
};

export const EditAddressOffline: Story = {
	name: "Edit address: Unreachable address shows offline",
	...screen({ switchDelayMs: 10 }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		const input = inputByLabel("Gateway address input");
		if (input === null) return;
		fillInput(input, "http://unreachable.example.ts.net:7777");
		commitInput(input);
		await waitFor(
			() => testIdText("gateway-row-coding").includes("offline"),
			"offline after address edit",
		);
	},
};

export const EditNameRequired: Story = {
	name: "Edit name error: Name is required",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		const input = inputByLabel("Gateway name input");
		if (input === null) return;
		fillInput(input, "");
		commitInput(input);
		await waitForTestId("gateway-field-error");
		await waitFor(
			() => testIdText("gateway-field-error").includes("Name is required"),
			"name required error",
		);
	},
};

export const EditAddressRequired: Story = {
	name: "Edit address error: Address is required",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		const input = inputByLabel("Gateway address input");
		if (input === null) return;
		fillInput(input, "");
		commitInput(input);
		await waitForTestId("gateway-field-error");
		await waitFor(
			() => testIdText("gateway-field-error").includes("Address is required"),
			"address required error",
		);
	},
};

export const EditUpdateError: Story = {
	name: "Edit gateway error: gateway: cannot rewrite saved gateways right now",
	...screen({ updateErrors: { home: "gateway: cannot rewrite saved gateways right now" } }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-home")) return;
		await delay(20);
		const input = inputByLabel("Gateway name input");
		if (input === null) return;
		fillInput(input, "bad");
		commitInput(input);
		await waitForTestId("gateway-field-error");
		await waitFor(
			() =>
				testIdText("gateway-field-error").includes(
					"gateway: cannot rewrite saved gateways right now",
				),
			"update error",
		);
	},
};

export const ReplaceToken: Story = {
	name: "Replace token: New token field and Save token",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-replace-token")) return;
		await waitForTestId("gateway-save-token");
	},
};

export const ReplaceTokenError: Story = {
	name: "Replace token error: gateway: 401 that is not this install's token",
	...screen({
		addDelayMs: 5,
		connectErrors: { badToken: "gateway: 401 that is not this install's token" },
	}),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-replace-token")) return;
		await waitForTestId("gateway-save-token");
		const tokenInput =
			document.querySelector('[data-testid="gateway-new-token"]') ??
			document.querySelector('input[aria-label="New gateway token"]');
		if (!(tokenInput instanceof HTMLInputElement)) return;
		fillInput(tokenInput, "wrong");
		const save = await waitForTestId("gateway-save-token");
		await waitFor(() => !save.matches(":disabled"), "Save token enabled");
		save.click();
		await waitForTestId("gateway-token-error");
		await waitFor(
			() =>
				testIdText("gateway-token-error").includes("401 that is not this install's token"),
			"token error",
		);
	},
};

export const CheckChecking: Story = {
	name: "Check gateway: Checking…",
	...screen({ checkDelayMs: 60_000 }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-check")) return;
		await waitFor(() => testIdText("gateway-check").includes("Checking…"), "Checking label");
	},
};

export const CheckResultOffline: Story = {
	name: "Check result: home checked offline",
	...screen({ checkDelayMs: 10, outcomes: { home: "offline" } }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-home")) return;
		await delay(20);
		if (!clickIfPresent("gateway-check")) return;
		await waitFor(
			() => testIdText("gateway-row-home").includes("offline"),
			"home offline after check",
		);
	},
};

export const SwitchConnecting: Story = {
	name: "Switch gateway: home connecting…",
	...screen({ outcomes: { home: "connected" }, switchDelayMs: 60_000 }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-home")) return;
		await waitForTestId("gateway-switch");
		await clickTestId("gateway-switch");
		await waitFor(
			() => testIdText("gateway-row-home").includes("connecting…"),
			"home connecting",
		);
	},
};

export const SwitchActive: Story = {
	name: "Switch gateway: home active",
	...screen({ outcomes: { home: "connected" }, switchDelayMs: 10 }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-row-home")) return;
		await waitForTestId("gateway-switch");
		await clickTestId("gateway-switch");
		await waitFor(
			() => testIdText("gateway-row-home").includes("active"),
			"home active after switch",
		);
	},
};

export const ForgetGateway: Story = {
	name: "Forget gateway: coding removed, home active",
	...screen({ outcomes: { home: "connected" } }),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (!clickIfPresent("gateway-forget")) return;
		await waitFor(
			() =>
				findTestId("gateway-row-coding") === null &&
				testIdText("gateway-row-home").includes("active"),
			"coding forgotten and home active",
		);
	},
};

export const ConnectPassword: Story = {
	name: "Connect gateway: Email and password form",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!findTestId("gateway-connect-method-password")) return;
		await waitForTestId("gateway-connect-email");
		await waitForTestId("gateway-connect-password");
	},
};

export const ConnectToken: Story = {
	name: "Connect gateway: Token or setup code form",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("token"))) return;
		await waitForTestId("gateway-connect-secret");
	},
};

export const ConnectPasskey: Story = {
	name: "Connect gateway: Passkey in browser form",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("passkey"))) return;
		await waitFor(
			() => testIdText("gateway-connect-submit").includes("Continue in browser"),
			"passkey submit label",
		);
	},
};

export const ConnectAddressOnly: Story = {
	name: "Connect gateway: web mobile, address only (no sign-in methods)",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		await waitForTestId("gateway-form");
	},
};

export const ConnectAddressRequired: Story = {
	name: "Connect gateway error: Address is required",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() => testIdText("gateway-connect-error").includes("Address is required"),
			"address required",
		);
	},
};

export const ConnectTokenRequired: Story = {
	name: "Connect gateway error: Token or setup code is required",
	...screen(),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("token"))) return;
		await waitForTestId("gateway-connect-secret");
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() => testIdText("gateway-connect-error").includes("Token or setup code is required"),
			"token required",
		);
	},
};

export const ConnectBadToken: Story = {
	name: "Connect gateway error: that is not this install's token…",
	...screen({ addDelayMs: 5 }),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("token"))) return;
		await waitForTestId("gateway-connect-secret");
		if (!fillField("Gateway name", "lab")) return;
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		if (!fillField("Token or setup code", "wrong")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() => testIdText("gateway-connect-error").includes("that is not this install's token"),
			"bad token error",
		);
	},
};

export const ConnectNoAnswer: Story = {
	name: "Connect gateway error: No answer from this address",
	...screen({ addDelayMs: 5 }),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("token"))) return;
		await waitForTestId("gateway-connect-secret");
		if (!fillField("Gateway address", "https://unreachable.example.ts.net")) return;
		if (!fillField("Token or setup code", "good-token")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() => testIdText("gateway-connect-error").includes("No answer from this address"),
			"no answer error",
		);
	},
};

export const ConnectBadPassword: Story = {
	name: "Connect gateway error: that email address and password do not match",
	...screen({
		addDelayMs: 5,
		session: { ...signedInSession, password: "a long enough password" },
	}),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!findTestId("gateway-connect-method-password")) return;
		await waitForTestId("gateway-connect-email");
		if (!fillField("Gateway name", "lab")) return;
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		if (!fillField("Email", "ada@example.com")) return;
		if (!fillField("Password", "wrong long password")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() =>
				testIdText("gateway-connect-error").includes(
					"that email address and password do not match",
				),
			"bad password error",
		);
	},
};

export const PasskeyWaiting: Story = {
	name: "Passkey waiting: Waiting for approval in your browser…",
	...screen({ addDelayMs: 5, handoff: { pendingPolls: 20, label: "Lab" } }),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("passkey"))) return;
		await waitFor(
			() => testIdText("gateway-connect-submit").includes("Continue in browser"),
			"passkey submit label",
		);
		if (!fillField("Gateway name", "Lab")) return;
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-passkey-waiting");
		await waitFor(
			() => testIdText("gateway-connect-submit").includes("Waiting for browser"),
			"waiting submit label",
		);
	},
};

export const PasskeyCancelled: Story = {
	name: "Passkey cancelled: waiting gone, form stays open",
	...screen({ addDelayMs: 5, handoff: { pendingPolls: 20 } }),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("passkey"))) return;
		await waitFor(
			() => testIdText("gateway-connect-submit").includes("Continue in browser"),
			"passkey submit label",
		);
		if (!fillField("Gateway name", "Lab")) return;
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-passkey-waiting");
		await clickTestId("gateway-passkey-cancel");
		await waitFor(
			() =>
				findTestId("gateway-passkey-waiting") === null &&
				findTestId("gateway-form") !== null &&
				testIdText("gateway-connect-submit").includes("Continue in browser"),
			"passkey cancelled form",
		);
	},
};

export const PasskeyBrowserCancelled: Story = {
	name: "Passkey error: the browser sign-in was cancelled: try again",
	...screen({ addDelayMs: 5, handoff: { mode: "cancelled" } }),
	play: async () => {
		if (!(await openConnectForm())) return;
		if (!(await selectMethod("passkey"))) return;
		await waitFor(
			() => testIdText("gateway-connect-submit").includes("Continue in browser"),
			"passkey submit label",
		);
		if (!fillField("Gateway name", "Lab")) return;
		if (!fillField("Gateway address", "https://lab.example.ts.net")) return;
		await clickTestId("gateway-connect-submit");
		await waitForTestId("gateway-connect-error");
		await waitFor(
			() =>
				testIdText("gateway-connect-error").includes(
					"the browser sign-in was cancelled: try again",
				),
			"passkey browser cancelled error",
		);
	},
};

export const CompactActionError: Story = {
	name: "Compact gateway action error: gateway: invalid response",
	...screen(),
	play: async () => {
		if (!(await gatewaysReady())) return;
		if (document.querySelector('[data-testid="storybook-phone-frame"]') === null) return;
		// The shared fake gateway resolves check and forget; compact has a real error strip for
		// when the bridge rejects, so stub the check result for this compact-only state.
		const bridge = window.__ACORND_TEST_BRIDGE__;
		if (bridge === undefined) return;
		bridge.gateways.check = async (): Promise<GatewayState> => {
			throw new Error("gateway: invalid response");
		};
		if (!clickIfPresent("gateway-row-home")) return;
		await delay(20);
		if (!clickIfPresent("gateway-check")) return;
		await waitForTestId("gateway-action-error");
		await waitFor(
			() => testIdText("gateway-action-error").includes("gateway: invalid response"),
			"gateway action error strip",
		);
	},
};
