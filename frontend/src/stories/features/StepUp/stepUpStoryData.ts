import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { consoleFixture } from "../../../storybook/fixtures";
import {
	clickEnabledTestId,
	fillTestId,
	waitForEnabled,
	waitForTestId,
} from "../../../storybook/play";

export interface StepUpFixtureOptions {
	passkeysAvailable?: boolean | undefined;
}

/** Signed-in fixture whose next sensitive action asks for a recent sign-in. */
export function stepUpFixture(options: StepUpFixtureOptions = {}): FakeGatewayOptions {
	const base = consoleFixture();
	const session = base.session ?? {};
	return {
		...base,
		session: {
			...session,
			setup: false,
			signedIn: true,
			stepUpRequired: true,
			passkeysAvailable: options.passkeysAvailable === true,
		},
	};
}

export async function openStepUp(): Promise<void> {
	await waitForTestId("person-add");
	await clickEnabledTestId("person-add");
	await fillTestId("person-email", "ana@example.com");
	await waitForEnabled("person-save");
	await clickEnabledTestId("person-save");
	await waitForTestId("step-up-dialog");
}
