import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import { consoleFixture } from "./fixtures";
import { clickTestId, waitForTestId } from "./play";
import {
	ALREADY_CLAIMED,
	BAD_EMAIL,
	emitSessionLost,
	fillField,
	GATEWAY_DOWN,
	HANDOFF_GONE,
	holdBridgeMethod,
	INVALID_LINK,
	INVITE_TOKEN,
	RESET_TOKEN,
	SETUP_CODE,
	SHORT_PASSWORD,
	waitFor,
	waitForPageText,
	waitForText,
	waitForValue,
	webSessionFixture,
	WRONG_PASSWORD,
	WRONG_SETUP_CODE,
	WRONG_TOKEN,
	SESSION_ENDED,
} from "./webSessionStoryData";

const meta = {
	title: "Screens/Web session",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function storybook(
	route: string,
	fixture: ReturnType<typeof webSessionFixture>,
): { storybook: { fixture: ReturnType<typeof webSessionFixture>; route: string } } {
	return { storybook: { fixture, route } };
}

const SIGNED_IN = { signedIn: true, passkeysAvailable: true } as const;

export const BusyOneMoment: Story = {
	name: "Busy — One moment, checking who this browser is",
	parameters: storybook("/", webSessionFixture()),
	render: () => {
		holdBridgeMethod("probeGateway");
		return <App />;
	},
	play: async () => {
		await waitForText("web-session-loading", "One moment");
		await waitForPageText("Checking who this browser is.");
	},
};

export const ClaimForm: Story = {
	name: "Claim — Setup code K7QM-2XPD, password form",
	parameters: storybook(
		`/setup#${SETUP_CODE}`,
		webSessionFixture({
			session: { setup: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await waitForValue("web-claim-code", SETUP_CODE);
		await waitForPageText("Claim this install");
	},
};

export const ClaimPasskeyOption: Story = {
	name: "Claim — Add a passkey option",
	parameters: storybook(
		`/setup#${SETUP_CODE}`,
		webSessionFixture({
			session: { setup: true, passkeysAvailable: true },
		}),
	),
	play: async () => {
		await waitForTestId("web-claim-passkey");
		await waitForValue("web-claim-code", SETUP_CODE);
		await waitForPageText("Add a passkey");
	},
};

export const ClaimPasskeySelected: Story = {
	name: "Claim — Add a passkey checked, Passkey name field",
	parameters: storybook(
		`/setup#${SETUP_CODE}`,
		webSessionFixture({
			session: { setup: true, passkeysAvailable: true },
		}),
	),
	play: async () => {
		await waitForTestId("web-claim-passkey");
		await clickTestId("web-claim-passkey");
		await waitForTestId("web-claim-passkey-name");
		await waitForText("web-claim-submit", "Claim with passkey");
		await waitForValue("web-claim-code", SETUP_CODE);
	},
};

export const ClaimWrongCode: Story = {
	name: "Claim error — that is not this install's setup code",
	parameters: storybook(
		"/setup",
		webSessionFixture({
			session: { setup: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await fillField("web-claim-code", "WRONG");
		await fillField("web-claim-email", "ada@example.com");
		await fillField("web-claim-name", "Ada");
		await fillField("web-claim-password", "a long enough password");
		await clickTestId("web-claim-submit");
		await waitForText("web-session-error", WRONG_SETUP_CODE);
	},
};

export const ClaimBadEmail: Story = {
	name: 'Claim error — "marcelo" is not an email address',
	parameters: storybook(
		"/setup",
		webSessionFixture({
			session: { setup: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await fillField("web-claim-code", SETUP_CODE);
		await fillField("web-claim-email", "marcelo");
		await fillField("web-claim-name", "Marcelo");
		await fillField("web-claim-password", "a long enough password");
		await clickTestId("web-claim-submit");
		await waitForText("web-session-error", BAD_EMAIL);
	},
};

export const ClaimAlreadyClaimed: Story = {
	name: "Claim error — this install already has an owner",
	parameters: storybook(
		"/setup",
		webSessionFixture({
			session: { setup: true, claimed: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await fillField("web-claim-code", SETUP_CODE);
		await fillField("web-claim-email", "marcelo@waisman.dev");
		await fillField("web-claim-name", "Marcelo");
		await fillField("web-claim-password", "a long enough password");
		await clickTestId("web-claim-submit");
		await waitForText("web-session-error", ALREADY_CLAIMED);
	},
};

export const SignInNoPasskey: Story = {
	name: "Sign in — passkeys unavailable, email and password",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await waitForTestId("web-sign-in-submit");
		await waitForPageText("Sign in with your email and password.");
		await waitForTestId("web-sign-in-token-toggle");
	},
};

export const SignInPasskey: Story = {
	name: "Sign in — password and Sign in with passkey",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: true },
		}),
	),
	play: async () => {
		await waitForTestId("web-sign-in-submit");
		await waitForTestId("web-sign-in-passkey");
	},
};

export const SignInTokenToggle: Story = {
	name: "Sign in — Install token toggle open",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await clickTestId("web-sign-in-token-toggle");
		await waitForTestId("web-sign-in-secret");
		await waitForPageText("Break-glass admin sign-in.");
	},
};

export const SignInWrongPassword: Story = {
	name: "Sign in error — that email address and password do not match",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				password: "a long enough password",
			},
		}),
	),
	play: async () => {
		await fillField("web-sign-in-email", "ada@example.com");
		await fillField("web-sign-in-password", "wrong long password");
		await clickTestId("web-sign-in-submit");
		await waitForText("web-session-error", WRONG_PASSWORD);
	},
};

export const SignInWrongToken: Story = {
	name: "Sign in error — that is not this install's token or its setup code",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await clickTestId("web-sign-in-token-toggle");
		await fillField("web-sign-in-secret", "wrong");
		await clickTestId("web-sign-in-token-submit");
		await waitForText("web-session-error", WRONG_TOKEN);
	},
};

export const SignInSessionEnded: Story = {
	name: "Sign in error — Your session ended. Sign in again.",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await waitForTestId("transcript");
		await waitFor(
			() =>
				(
					window as unknown as {
						__ACORND_TEST_GATEWAY__?: { emitSessionLost?: () => void };
					}
				).__ACORND_TEST_GATEWAY__?.emitSessionLost !== undefined
					? true
					: null,
			"the fake gateway control",
		);
		emitSessionLost();
		await waitForText("web-session-error", SESSION_ENDED);
	},
};

export const SignInPasskeyWaiting: Story = {
	name: "Sign in — Waiting for passkey…",
	parameters: storybook(
		"/",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: true },
		}),
	),
	play: async () => {
		await waitForTestId("web-sign-in-passkey");
		holdBridgeMethod("signInPasskey");
		await clickTestId("web-sign-in-passkey");
		await waitForText("web-sign-in-passkey", "Waiting for passkey…");
	},
};

export const InviteForm: Story = {
	name: "Invite — Accept your invite, Invite code ABCDEFGH23456789",
	parameters: storybook(
		`/invite#${INVITE_TOKEN}`,
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				linkEmail: "invited@example.com",
			},
		}),
	),
	play: async () => {
		await waitForValue("web-invite-code", INVITE_TOKEN);
		await waitForPageText("Accept your invite");
	},
};

export const InviteInvalidCode: Story = {
	name: "Invite error — this link is not valid: ask the admin for a new one",
	parameters: storybook(
		"/invite#WRONG-TOKEN-2345",
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				linkError: INVALID_LINK,
			},
		}),
	),
	play: async () => {
		await fillField("web-invite-password", "a fresh long password");
		await clickTestId("web-invite-submit");
		await waitForText("web-session-error", INVALID_LINK);
	},
};

export const ResetForm: Story = {
	name: "Reset — Reset your password, Reset code JKMNPRSTUVWXYZ23",
	parameters: storybook(
		`/reset#${RESET_TOKEN}`,
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				linkEmail: "invited@example.com",
			},
		}),
	),
	play: async () => {
		await waitForValue("web-reset-code", RESET_TOKEN);
		await waitForPageText("Reset your password");
	},
};

export const ResetShortPassword: Story = {
	name: "Reset error — password must be at least 12 characters",
	parameters: storybook(
		`/reset#${RESET_TOKEN}`,
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				linkEmail: "invited@example.com",
			},
		}),
	),
	play: async () => {
		await fillField("web-reset-password", "short");
		await clickTestId("web-reset-submit");
		await waitForText("web-session-error", SHORT_PASSWORD);
	},
};

export const ResetInvalidCode: Story = {
	name: "Reset error — this link is not valid: ask the admin for a new one",
	parameters: storybook(
		"/reset#WRONG-TOKEN-2345",
		webSessionFixture({
			session: {
				signedIn: false,
				passkeysAvailable: false,
				linkError: INVALID_LINK,
			},
		}),
	),
	play: async () => {
		await fillField("web-reset-password", "a fresh long password");
		await clickTestId("web-reset-submit");
		await waitForText("web-session-error", INVALID_LINK);
	},
};

export const DesktopHandoffSignIn: Story = {
	name: "Desktop handoff — Sign in to connect your desktop",
	parameters: storybook(
		"/desktop/connect#request-123",
		webSessionFixture({
			session: { signedIn: false, passkeysAvailable: true },
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForTestId("web-sign-in-passkey");
		await waitForPageText("Sign in to connect your desktop");
		await waitForPageText("Sign in with a passkey or password to approve the desktop app.");
	},
};

export const DesktopHandoffPending: Story = {
	name: "Desktop handoff — pending approval for Studio Mac",
	parameters: storybook(
		"/desktop/connect#request-123",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForText("desktop-handoff-device", "Studio Mac");
		await waitForTestId("desktop-handoff-approve");
		await waitForTestId("desktop-handoff-cancel");
	},
};

export const DesktopHandoffApproved: Story = {
	name: "Desktop handoff — Approved. Return to the desktop app",
	parameters: storybook(
		"/desktop/connect#request-123",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForTestId("desktop-handoff-approve");
		await clickTestId("desktop-handoff-approve");
		await waitForText("desktop-handoff-result", "Approved. Return to the desktop app");
	},
};

export const DesktopHandoffCancelled: Story = {
	name: "Desktop handoff — Cancelled. No desktop session was created",
	parameters: storybook(
		"/desktop/connect#request-123",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForTestId("desktop-handoff-cancel");
		await clickTestId("desktop-handoff-cancel");
		await waitForText("desktop-handoff-result", "Cancelled. No desktop session was created");
	},
};

export const DesktopHandoffMissing: Story = {
	name: "Desktop handoff — missing request error",
	parameters: storybook(
		"/desktop/connect",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForText("desktop-handoff-error", "missing its request");
	},
};

export const DesktopHandoffExpired: Story = {
	name: "Desktop handoff — this desktop sign-in expired or was cancelled",
	parameters: storybook(
		"/desktop/connect#request-expired",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { infoError: HANDOFF_GONE },
		}),
	),
	play: async () => {
		await waitForText("desktop-handoff-error", HANDOFF_GONE);
	},
};

export const DesktopHandoffInfoError: Story = {
	name: "Desktop handoff info error — the gateway is down",
	parameters: storybook(
		"/desktop/connect#request-info-error",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { infoError: GATEWAY_DOWN },
		}),
	),
	play: async () => {
		await waitForText("desktop-handoff-error", GATEWAY_DOWN);
	},
};

export const DesktopHandoffDecisionError: Story = {
	name: "Desktop handoff decision error — this desktop sign-in expired or was cancelled",
	parameters: storybook(
		"/desktop/connect#request-decision-error",
		webSessionFixture({
			session: SIGNED_IN,
			handoff: { label: "Studio Mac", decisionError: HANDOFF_GONE },
		}),
	),
	play: async () => {
		await waitForTestId("desktop-handoff-approve");
		await clickTestId("desktop-handoff-approve");
		await waitForText("desktop-handoff-error", HANDOFF_GONE);
		await waitForText("desktop-handoff-device", "Studio Mac");
	},
};

export const DesktopHandoffStepUp: Story = {
	name: "Desktop handoff — step-up Confirm it's you",
	parameters: storybook(
		"/desktop/connect#request-step-up",
		webSessionFixture({
			session: { signedIn: true, stepUpRequired: true, passkeysAvailable: true },
			handoff: { label: "Studio Mac" },
		}),
	),
	play: async () => {
		await waitForTestId("desktop-handoff-approve");
		await clickTestId("desktop-handoff-approve");
		await waitForTestId("step-up-dialog");
		await waitForTestId("step-up-passkey");
		await waitForPageText("Confirm it's you");
	},
};

export const NonWebHostFallback: Story = {
	name: "Non-web host — desktop console opens, no gate",
	parameters: storybook(
		"/",
		webSessionFixture({
			kind: "tauri",
			session: { signedIn: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await waitForTestId("transcript");
	},
};

export const SignedInWebFallback: Story = {
	name: "Signed-in web — no gate, No sessions yet",
	parameters: storybook(
		"/",
		webSessionFixture({
			fixture: consoleFixture({ empty: true }),
			session: { signedIn: true, passkeysAvailable: false },
		}),
	),
	play: async () => {
		await waitForPageText("No sessions yet");
	},
};
