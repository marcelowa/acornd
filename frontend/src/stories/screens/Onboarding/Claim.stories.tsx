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
	waitForValue,
} from "./onboardingStoryData";

const meta = {
	title: "Screens/Onboarding/Claim",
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

export const ClaimForm: Story = {
	name: "Claim: Form — Setup code, Admin email, Name and Password fields",
	parameters: at("claim", onboardingFixture({ session: { setup: true, signedIn: false } })),
};

export const ClaimWrongCode: Story = {
	name: "Claim: Error — that is not this install's setup code",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-code", "AAAA-AAAA");
		await fillField("onboarding-claim-email", "marcelo@example.com");
		await fillField("onboarding-claim-name", "Marcelo");
		await fillField("onboarding-claim-password", "marcelo password");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", "that is not this install's setup code");
	},
};

export const ClaimBadEmail: Story = {
	name: 'Claim: Error — "marcelo" is not an email address',
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-email", "marcelo");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", '"marcelo" is not an email address');
	},
};

export const ClaimAlreadyClaimed: Story = {
	name: "Claim: Error — already has an owner, Sign in instead",
	parameters: at(
		"connect",
		onboardingFixture({ session: { setup: true, signedIn: false, claimed: true } }),
	),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-email", "marcelo@example.com");
		await fillField("onboarding-claim-name", "Marcelo");
		await fillField("onboarding-claim-password", "fresh install password");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", "this install already has an owner");
		await waitForTestId("onboarding-sign-in");
	},
};

export const ClaimSignInInstead: Story = {
	name: "Claim: Sign in instead — Connect with address kept",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await clickTestId("onboarding-sign-in");
		await waitForTestId("onboarding-connect-submit");
		await waitForValue("onboarding-address", "https://fresh.example.ts.net");
	},
};
