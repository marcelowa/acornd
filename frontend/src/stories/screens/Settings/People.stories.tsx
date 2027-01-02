import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { Person } from "../../../bridge";
import {
	defaultGateways,
	defaultSlice8DefaultsState,
	defaultSlice8People,
	defaultSlice8UpdateStatus,
	type FakeGatewayOptions,
	type FakeSlice8Method,
} from "../../../storybook/fakeGateway";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";
import { cloneFixture, wireFixtures } from "../../../storybook/wireFixtures";

const PEOPLE_ROUTE = "/settings/people?workspace=home&view=settings";
const PEOPLE_WORKSPACE = "home";

const peopleCatalog = {
	providers: [
		{
			id: "anthropic",
			name: "Anthropic",
			authenticated: false,
			authTypes: ["api_key", "oauth"],
			models: [
				{
					id: "sonnet-4.5",
					name: "sonnet-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
				{
					id: "haiku-4.5",
					name: "haiku-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium"],
				},
				{
					id: "opus-4.5",
					name: "opus-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
		{
			id: "openai",
			name: "OpenAI",
			authenticated: true,
			authType: "api_key",
			source: "env",
			authTypes: ["api_key"],
			models: [
				{
					id: "gpt-5.2",
					name: "gpt-5.2",
					contextWindow: 400000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
		{
			id: "local",
			name: "Local",
			authenticated: false,
			authTypes: [],
			models: [{ id: "faux-1", name: "faux-1" }],
		},
	],
};

interface PeopleFixtureOptions {
	people?: Person[] | undefined;
	errors?: Partial<Record<FakeSlice8Method, string>> | undefined;
	delayMs?: Partial<Record<string, number>> | undefined;
	providerCatalog?: unknown;
	overrides?: FakeGatewayOptions["overrides"];
}

function peopleFixture(options: PeopleFixtureOptions = {}): FakeGatewayOptions {
	const updateStatus = cloneFixture(defaultSlice8UpdateStatus);
	const workspaceState = {
		...cloneFixture(wireFixtures.state),
		...cloneFixture(defaultSlice8DefaultsState),
		update: {
			current: updateStatus.current,
			latest: updateStatus.latest,
			available: updateStatus.available,
			failed: updateStatus.failed,
			restartRequired: updateStatus.restartRequired,
		},
	};
	return {
		gateways: cloneFixture(defaultGateways),
		activeId: defaultGateways[0]?.id ?? "coding",
		providerState: workspaceState,
		providerCatalog: options.providerCatalog ?? peopleCatalog,
		session: { setup: false, signedIn: true, email: "marcelo@waisman.dev" },
		slice8: {
			people: cloneFixture(options.people ?? defaultSlice8People),
			updateStatus,
			...(options.errors === undefined ? {} : { errors: options.errors }),
			...(options.delayMs === undefined ? {} : { delayMs: options.delayMs }),
		},
		...(options.overrides === undefined ? {} : { overrides: options.overrides }),
	};
}

function storyParameters(fixture: FakeGatewayOptions) {
	return {
		storybook: {
			fixture,
			route: PEOPLE_ROUTE,
			workspace: PEOPLE_WORKSPACE,
		},
	};
}

const revokedPeople = cloneFixture(defaultSlice8People).map((person) =>
	person.email === "guest@example.com"
		? {
				...person,
				state: "revoked",
				has_password: false,
				passkeys: undefined,
				link: undefined,
			}
		: person,
);

function setInputValue(testId: string, value: string): void {
	const element = findTestId(testId);
	if (!(element instanceof HTMLInputElement)) {
		throw new Error(`data-testid="${testId}" is not an input`);
	}
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function waitForText(testId: string, expected: string, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const element = findTestId(testId);
		if (element !== null && (element.textContent ?? "").includes(expected)) return;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 20);
		});
	}
	throw new Error(`data-testid="${testId}" did not show "${expected}" within ${timeoutMs}ms`);
}

async function waitForEnabled(testId: string, timeoutMs = 3000): Promise<HTMLElement> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const element = findTestId(testId);
		if (element instanceof HTMLButtonElement && !element.disabled) return element;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 20);
		});
	}
	throw new Error(`data-testid="${testId}" did not become enabled within ${timeoutMs}ms`);
}

/** Let passive effects register the pane resource before a play click starts a mutation. */
async function waitForPeopleCards(): Promise<void> {
	await waitForTestId("people-cards");
	await new Promise<void>((resolve) => {
		window.setTimeout(resolve, 50);
	});
}

async function openPerson(email: string): Promise<void> {
	await waitForPeopleCards();
	await clickTestId(`person-row-${email}`);
	await waitForTestId("person-detail");
}

const meta = {
	title: "Screens/Settings/People",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
	name: "People: Loading — pane skeleton while people load",
	parameters: storyParameters(
		peopleFixture({
			overrides: { listPeople: { gate: "people-loading" } },
		}),
	),
};

export const LoadError: Story = {
	name: "People: Load error — this install has no book of people, Retry",
	parameters: storyParameters(
		peopleFixture({
			errors: { listPeople: "this install has no book of people" },
		}),
	),
};

export const EmptyInstall: Story = {
	name: "People: Empty install — acornd people claim you@example.com",
	parameters: storyParameters(peopleFixture({ people: [] })),
};

export const PeopleCards: Story = {
	name: "People: List — name, email, status and role",
	parameters: storyParameters(peopleFixture()),
};

export const RevokedRow: Story = {
	name: "People: Details revoked — Restore",
	parameters: storyParameters(peopleFixture({ people: revokedPeople })),
	play: async () => {
		await openPerson("guest@example.com");
		await waitForTestId("person-restore-guest@example.com");
	},
};

export const Details: Story = {
	name: "People: Details — models, Create workspaces, times and actions",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await openPerson("sofia@example.com");
	},
};

const waitingGuest = cloneFixture(defaultSlice8People).map((person) =>
	person.email === "guest@example.com"
		? { ...person, link: { kind: "invite", expires: "2026-04-21T14:00:00" } }
		: person,
);

export const DetailsNoCredential: Story = {
	name: "People: Details — no credential, invite link open",
	parameters: storyParameters(peopleFixture({ people: waitingGuest })),
	play: async () => {
		await openPerson("guest@example.com");
		await waitForTestId("person-no-credential");
		await waitForTestId("person-link-state");
	},
};

export const AddPersonForm: Story = {
	name: "People: Add person form — empty fields",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await waitForPeopleCards();
		await clickTestId("person-add");
		await waitForTestId("person-form");
	},
};

export const AddPersonBusy: Story = {
	name: "People: Add person busy — Saving…",
	parameters: storyParameters(
		peopleFixture({
			delayMs: { addPerson: 60000 },
		}),
	),
	play: async () => {
		await waitForPeopleCards();
		await clickTestId("person-add");
		await waitForTestId("person-form");
		setInputValue("person-email", "ana@example.com");
		await waitForEnabled("person-save");
		await clickTestId("person-save");
		await waitForText("person-save", "Saving…");
	},
};

export const ModelsDialog: Story = {
	name: "People: Models dialog — 2 of 5 models allowed",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-models-sofia@example.com");
		await waitForTestId("person-models-dialog");
	},
};

export const ModelsDialogEmpty: Story = {
	name: "People: Models dialog empty — no models to choose from yet",
	parameters: storyParameters(peopleFixture({ providerCatalog: { providers: [] } })),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-models-sofia@example.com");
		await waitForTestId("person-models-dialog");
	},
};

export const InviteLinkDialog: Story = {
	name: "People: Invite link dialog — URL, code and expiry",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await openPerson("guest@example.com");
		await clickTestId("person-invite-guest@example.com");
		await waitForTestId("person-link-dialog");
	},
};

export const ResetLinkDialog: Story = {
	name: "People: Reset link dialog — URL, code and expiry",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-reset-sofia@example.com");
		await waitForTestId("person-link-dialog");
	},
};

export const EndSessionsDialog: Story = {
	name: "People: End sessions dialog — sign out every device",
	parameters: storyParameters(peopleFixture()),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-sessions-sofia@example.com");
		await waitForTestId("person-sessions-dialog");
	},
};

export const EndSessionsError: Story = {
	name: "People: End sessions dialog error — sessions could not be ended",
	parameters: storyParameters(
		peopleFixture({
			errors: { revokePersonSessions: "gateway: sessions could not be ended" },
		}),
	),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-sessions-sofia@example.com");
		await waitForTestId("person-sessions-dialog");
		await clickTestId("person-sessions-confirm-sofia@example.com");
		await waitForTestId("person-sessions-error");
	},
};

export const EndSessionsBusy: Story = {
	name: "People: End sessions busy — Ending…",
	parameters: storyParameters(
		peopleFixture({
			delayMs: { revokePersonSessions: 60000 },
		}),
	),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-sessions-sofia@example.com");
		await waitForTestId("person-sessions-dialog");
		await clickTestId("person-sessions-confirm-sofia@example.com");
		await waitForText("person-sessions-confirm-sofia@example.com", "Ending…");
	},
};

export const ActionError: Story = {
	name: "People: Action error — no reset link for this person, Dismiss",
	parameters: storyParameters(
		peopleFixture({
			errors: { createResetLink: "gateway: no reset link for this person" },
		}),
	),
	play: async () => {
		await openPerson("sofia@example.com");
		await clickTestId("person-reset-sofia@example.com");
		await waitForTestId("people-action-error");
	},
};
