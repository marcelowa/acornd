import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { Person } from "../../../bridge";
import {
	defaultGateways,
	defaultSlice8DefaultsState,
	defaultSlice8People,
	type FakeGatewayOptions,
} from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import { cloneFixture, wireFixtures } from "../../../storybook/wireFixtures";
import { PeopleListCreateToggle, PeopleListMemberships } from "./PeopleList";
import { settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/5 People",
	component: App,
	decorators: withMocks({ PeopleList: PeopleListCreateToggle }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

// The gateway stores these two as dates only today; the times here show the wanted format.
const times: Record<string, [string, string?]> = {
	"marcelo@waisman.dev": ["2026-04-21T14:00:00", "2026-12-17T09:12:00"],
	"sofia@example.com": ["2026-11-20T18:30:00", "2026-12-16T21:05:00"],
	"guest@example.com": ["2026-12-15T11:45:00"],
};

const people: Person[] = defaultSlice8People.map((person) => ({
	...person,
	created: times[person.email]?.[0],
	last_seen: times[person.email]?.[1],
}));

const fixture: FakeGatewayOptions = {
	gateways: defaultGateways,
	activeId: defaultGateways[0]?.id ?? "coding",
	providerState: {
		...cloneFixture(wireFixtures.state),
		...cloneFixture(defaultSlice8DefaultsState),
	},
	session: { setup: false, signedIn: true, email: "marcelo@waisman.dev" },
	slice8: { people },
};

const parameters = {
	storybook: {
		fixture,
		route: "/settings/people?workspace=home&view=settings",
		workspace: "home",
	},
};

async function openPerson(): Promise<void> {
	await waitForTestId("people-cards");
	await settle();
	await clickTestId("person-row-sofia@example.com");
	await waitForTestId("person-detail");
}

export const List: Story = {
	name: "5.1 People list: name, email, status, role",
	parameters,
	play: async () => {
		await waitForTestId("people-cards");
	},
};

export const Detail: Story = {
	name: "5.2a Person details: one Create workspaces switch",
	parameters,
	play: openPerson,
};

export const DetailMemberships: Story = {
	name: "5.2b Person details: a switch per workspace (other reading)",
	decorators: withMocks({ PeopleList: PeopleListMemberships }),
	parameters,
	play: async () => {
		await openPerson();
		await waitForTestId("person-workspaces");
	},
};
