import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, fillTestId, waitForTestId } from "../../../storybook/play";
import { settingsFixture, settingsRoute } from "../../screens/Settings/settingsGeneralFixtures";
import { PasskeyList } from "./PasskeyList";
import { PasswordInput } from "./PasswordInput";
import { phone, settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/6 Account",
	component: App,
	decorators: withMocks({ plainAccount: true, PasswordInput, PasskeyList }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const parameters = {
	storybook: { fixture: settingsFixture(), route: settingsRoute("account"), workspace: "home" },
};

async function showForm(): Promise<void> {
	const form = await waitForTestId("account-password-form");
	await settle();
	form.scrollIntoView({ block: "center" });
}

export const Plain: Story = {
	name: "6.1 Change password without the passphrase sentence",
	parameters,
	play: showForm,
};

export const Shown: Story = {
	name: "6.2 Eye buttons: new password shown, confirm hidden",
	parameters,
	play: async () => {
		await showForm();
		await fillTestId("account-new-password", "correct horse battery");
		await fillTestId("account-confirm-password", "correct horse battery");
		await clickTestId("account-new-password-reveal");
	},
};

export const Phone: Story = {
	name: "6.3 Change password on a phone: labels above full-width fields",
	globals: phone,
	parameters,
	play: showForm,
};

const passkeys = [
	{
		id: "pk-laptop",
		name: "Laptop",
		created: "2026-12-01T10:00:00Z",
		rp_id: "coding.tailed76ef.ts.net",
	},
	{
		id: "pk-phone",
		name: "Phone",
		created: "2026-12-10T10:00:00Z",
		rp_id: "coding.tailed76ef.ts.net",
	},
];

const passkeyParameters = {
	storybook: {
		fixture: settingsFixture({ session: { passkeysAvailable: true, passkeys } }),
		route: settingsRoute("account"),
		workspace: "home",
	},
};

async function showPasskeys(): Promise<void> {
	const list = await waitForTestId("mock-passkeys");
	await settle();
	list.closest(".card")?.scrollIntoView({ block: "center" });
}

export const Passkeys: Story = {
	name: "6.4a Passkeys as cards",
	globals: { host: "web" },
	parameters: passkeyParameters,
	play: showPasskeys,
};

export const PasskeyRename: Story = {
	name: "6.4b Passkeys as cards: renaming one",
	globals: { host: "web" },
	parameters: passkeyParameters,
	play: async () => {
		await showPasskeys();
		await clickTestId("account-passkey-rename-pk-laptop");
	},
};
