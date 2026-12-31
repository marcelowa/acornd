import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { OnboardingStep } from "../../../onboardingData";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	fillField,
	onboardingFixture,
	openClaimFromConnect,
	waitForText,
	waitForTextInPage,
} from "./onboardingStoryData";

const meta = {
	title: "Screens/Onboarding/Connect",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function at(step: OnboardingStep, fixture: FakeGatewayOptions) {
	return { storybook: { fixture, route: `/setup/${step}` } };
}

export const ConnectPassword: Story = {
	name: "Connect: Password — Email and password fields",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
};

export const ConnectToken: Story = {
	name: "Connect: Token — Install token or setup code field",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await waitForTestId("onboarding-secret");
	},
};

export const ConnectPasskey: Story = {
	name: "Connect: Passkey — Passkey in browser note",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await waitForTestId("onboarding-passkey-note");
	},
};

export const ConnectPasskeyWaiting: Story = {
	name: "Connect: Passkey waiting — Cancel browser sign-in",
	parameters: at(
		"connect",
		onboardingFixture({
			session: { setup: false, signedIn: false },
			handoff: { pendingPolls: 500 },
			addDelayMs: 1,
		}),
	),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await clickTestId("onboarding-connect-submit");
		await waitForTestId("onboarding-passkey-waiting");
		await waitForTestId("onboarding-passkey-cancel");
	},
};

export const ConnectPasskeyCancelled: Story = {
	name: "Connect: Passkey cancelled — the browser sign-in was cancelled",
	parameters: at(
		"connect",
		onboardingFixture({
			session: { setup: false, signedIn: false },
			handoff: { mode: "cancelled" },
			addDelayMs: 1,
		}),
	),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await clickTestId("onboarding-connect-submit");
		await waitForText("onboarding-connect-error", "the browser sign-in was cancelled");
	},
};

export const ConnectWrongPassword: Story = {
	name: "Connect: Error — that email address and password do not match",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await fillField("onboarding-email", "ada@example.com");
		await fillField("onboarding-password", "wrong long password");
		await clickTestId("onboarding-connect-submit");
		await waitForText(
			"onboarding-connect-error",
			"that email address and password do not match",
		);
	},
};

export const ConnectWrongToken: Story = {
	name: "Connect: Error — that is not this install's token",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await fillField("onboarding-secret", "wrong");
		await clickTestId("onboarding-connect-submit");
		await waitForText(
			"onboarding-connect-error",
			"that is not this install's token or its setup code",
		);
	},
};

export const ConnectUnreachable: Story = {
	name: "Connect: Error — No answer from this address",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await fillField("onboarding-address", "https://unreachable.example.ts.net");
		await fillField("onboarding-secret", "good-token");
		await clickTestId("onboarding-connect-submit");
		await waitForText("onboarding-connect-error", "No answer from this address");
	},
};

export const ConnectSetupDetected: Story = {
	name: "Connect: Setup detected — opens Claim with K7QM-2XPD",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await waitForTextInPage("Claim this install");
	},
};
