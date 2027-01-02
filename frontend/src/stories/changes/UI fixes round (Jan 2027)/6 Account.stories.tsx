import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, fillTestId, waitForTestId } from "../../../storybook/play";
import { settingsFixture, settingsRoute } from "../../screens/Settings/settingsGeneralFixtures";
import { PasswordInput } from "./PasswordInput";
import { phone, settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/6 Account",
	component: App,
	decorators: withMocks({ plainAccount: true, PasswordInput }),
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
