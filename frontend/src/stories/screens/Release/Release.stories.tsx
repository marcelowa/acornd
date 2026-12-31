import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { UpdateRelease, UpdateStatus } from "../../../bridge";
import { defaultSlice8Releases, type FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { findTestId, waitForTestId } from "../../../storybook/play";
import {
	W10_WORKSPACE,
	clickWhenEnabled,
	releaseRoute,
	w10Fixture,
	waitFor,
	waitForTestIdText,
	waitForText,
	type W10FixtureInput,
} from "../updateStoryData";

function releaseStory(fixture: FakeGatewayOptions, tag?: string) {
	return {
		storybook: {
			fixture,
			route: releaseRoute(tag),
			workspace: W10_WORKSPACE,
		},
	};
}

function releaseFixture(
	update: Partial<UpdateStatus>,
	extra: Omit<W10FixtureInput, "updateStatus"> = {},
): FakeGatewayOptions {
	return w10Fixture({ ...extra, updateStatus: update });
}

function releasesFor(
	current: string,
	relations: Partial<Record<string, UpdateRelease["relation"]>> = {},
	notes: Partial<Record<string, string>> = {},
): UpdateRelease[] {
	return defaultSlice8Releases.map((release) => ({
		...release,
		relation:
			relations[release.tag] ?? (release.tag === current ? "running" : release.relation),
		...(notes[release.tag] === undefined ? {} : { notes: notes[release.tag] as string }),
	}));
}

const VERSION_144_RELEASES = releasesFor("v0.14.4", {
	"v0.14.4": "running",
	"v0.14.3": "older",
	"v0.14.2": "older",
});

// The release page sits outside the compact shell, so its dialog uses viewport units. Cap the
// dialog to the 360px story frame in compact so the full sheet stays inside the phone screen.
const withCompactDialogWidth: Decorator = (Story, context) => {
	if (context.globals.layout !== "compact") return <Story />;
	return (
		<>
			<style>{`.w10-release-compact .pdlg { max-width: calc(360px - 32px); }`}</style>
			<div className="w10-release-compact" style={{ display: "contents" }}>
				<Story />
			</div>
		</>
	);
};

const meta = {
	title: "Screens/Release",
	component: App,
	decorators: [withCompactDialogWidth],
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const GatewayUnanswered: Story = {
	name: "Release: Unanswered — The gateway has not answered yet",
	parameters: releaseStory(
		w10Fixture({
			overrides: { updateStatus: { gate: "update-status" } },
		}),
	),
	play: async () => {
		await waitForTestId("release-screen");
		await waitForTestIdText("release-state", "The gateway has not answered yet");
	},
};

export const Applying: Story = {
	name: "Release: Applying — Installing v0.14.4",
	parameters: releaseStory(
		releaseFixture(
			{
				available: true,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ overrides: { applyUpdate: { gate: "apply-update" } } },
		),
		"v0.14.4",
	),
	play: async () => {
		await waitForTestId("release-install");
		await clickWhenEnabled("release-install");
		await waitForTestIdText("release-state", "Installing v0.14.4");
		await waitForTestIdText("release-install", "Installing…");
	},
};

export const RestartPending: Story = {
	name: "Release: Restart pending — Restart button, files swapped",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "v0.14.2",
				latest: "v0.14.4",
				available: false,
				failed: "",
				restartRequired: true,
				runsActive: false,
				runs: [],
			},
			{ releases: releasesFor("v0.14.2") },
		),
		"v0.14.4",
	),
	play: async () => {
		await waitForTestIdText("release-state", "Restart pending");
		await waitForText("running v0.14.2 · the files are swapped, the old process still answers");
		await waitForTestIdText("release-restart", "Restart");
	},
};

export const SourceError: Story = {
	name: "Release: Source error — releases: github answered 502 Bad Gateway",
	parameters: releaseStory(
		releaseFixture(
			{
				available: true,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{
				overrides: {
					updateReleases: { error: "releases: github answered 502 Bad Gateway" },
				},
			},
		),
		"v0.14.4",
	),
	play: async () => {
		await waitForTestIdText("release-state", "The release source did not answer");
		await waitForText("releases: github answered 502 Bad Gateway");
		await waitForText("running v0.14.2 · last known release v0.14.4");
	},
};

export const DevBuild: Story = {
	name: "Release: Dev build — not a release tag",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "dev",
				latest: "v0.14.4",
				available: false,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{
				releases: releasesFor("dev", {
					"v0.15.0-rc.1": "unknown",
					"v0.14.4": "unknown",
					"v0.14.3": "unknown",
					"v0.14.2": "unknown",
				}),
			},
		),
	),
	play: async () => {
		await waitForText("dev build — not a release tag");
		await waitForTestIdText("release-state", "dev build");
		await waitForText(
			"Not a release tag. Releases can still be installed by hand; nothing prompts.",
		);
	},
};

export const NewerRelease: Story = {
	name: "Release: Newer release v0.14.4 — notes, changes in between, Keep VMs and active runs",
	parameters: releaseStory(releaseFixture({}), "v0.14.4"),
	play: async () => {
		await waitForTestIdText("release-state", "Newer release: v0.14.4");
		await waitForTestId("release-card");
		await waitForTestIdText("release-notes", "Faster transcript paging");
		await waitFor(
			() => document.querySelectorAll('[data-testid="release-notes"] ul li').length === 3,
			"release notes did not render three list items",
		);
		await waitForTestId("release-between");
		await waitForText("Remote access details");
		await waitForTestIdText("release-runs-line", "3 runs are live across acornd (2), site (1)");
		await waitForTestId("release-vms-keep");
		await waitFor(
			() => findTestId("release-vms-keep")?.getAttribute("aria-pressed") === "true",
			"Keep VMs was not pressed",
		);
		await waitForTestId("release-install");
	},
};

export const UpToDate: Story = {
	name: "Release: Up to date — v0.14.4 is the newest production release",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "v0.14.4",
				latest: "v0.14.4",
				available: false,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ releases: VERSION_144_RELEASES },
		),
	),
	play: async () => {
		await waitForTestIdText("release-state", "Up to date");
		await waitForText("running v0.14.4 · the newest production release");
		await waitForTestId("release-card");
	},
};

export const VersionTag: Story = {
	name: "Release: Version tag v0.14.3 — older than the running build",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "v0.14.4",
				latest: "v0.14.4",
				available: false,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ releases: VERSION_144_RELEASES },
		),
		"v0.14.3",
	),
	play: async () => {
		await waitForTestIdText("release-state", "Version v0.14.3");
		await waitForTestIdText("release-card", "v0.14.3");
		await waitForText("older than the running build");
		await waitForTestId("release-install");
	},
};

export const RolledBack: Story = {
	name: "Release: Rolled back — Rolled back, update: staged v0.14.4 does not run: exit status 1",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "v0.14.2",
				latest: "v0.14.4",
				available: true,
				failed: "update: staged v0.14.4 does not run: exit status 1",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ releases: releasesFor("v0.14.2") },
		),
		"v0.14.4",
	),
	play: async () => {
		await waitForTestId("release-rolled-back");
		await waitForText("Rolled back");
		await waitForText("update: staged v0.14.4 does not run: exit status 1");
		await waitForText("v0.14.2 is running. Check the next release, or roll back by hand.");
	},
};

export const MissingTag: Story = {
	name: "Release: Missing tag — No such release, release not found",
	parameters: releaseStory(
		releaseFixture(
			{
				available: true,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ overrides: { updateRelease: { error: "release not found" } } },
		),
		"vnope-v0.0.0",
	),
	play: async () => {
		await waitForTestId("release-missing");
		await waitForText("No such release");
		await waitForText("release not found");
	},
};

export const NotesLoading: Story = {
	name: "Release: Notes loading — Reading the release notes…",
	parameters: releaseStory(
		releaseFixture(
			{
				available: true,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ overrides: { updateNotes: { gate: "release-notes" } } },
		),
		"v0.14.3",
	),
	play: async () => {
		await waitForTestId("release-card");
		await waitForTestIdText("release-notes", "Reading the release notes…");
		await waitForTestId("release-between");
		await waitForText("Reading the notes…");
	},
};

export const NoNotes: Story = {
	name: "Release: No notes — This release shipped no notes.",
	parameters: releaseStory(
		releaseFixture(
			{
				current: "v0.14.4",
				latest: "v0.14.4",
				available: false,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ releases: releasesFor("v0.14.4", {}, { "v0.14.4": "" }) },
		),
		"v0.14.4",
	),
	play: async () => {
		await waitForTestId("release-card");
		await waitForTestIdText("release-notes", "This release shipped no notes.");
	},
};

export const PreRelease: Story = {
	name: "Pre-release: Builds on — v0.15.0-rc.1 card and Preview build notes",
	parameters: releaseStory(releaseFixture({})),
	play: async () => {
		await waitForTestId("release-screen");
		await clickWhenEnabled("release-prerelease");
		await waitForTestId("release-row-v0.15.0-rc.1");
		await clickWhenEnabled("release-row-v0.15.0-rc.1");
		await waitForTestIdText("release-card", "v0.15.0-rc.1");
		await waitForTestIdText("release-notes", "Preview build");
		await waitForTestId("release-between");
		await waitForText("v0.14.4");
	},
};

export const VMClean: Story = {
	name: "VMs: Start clean — Start clean selected",
	parameters: releaseStory(releaseFixture({}), "v0.14.4"),
	play: async () => {
		await waitForTestId("release-vms-clean");
		await clickWhenEnabled("release-vms-clean");
		await waitFor(
			() => findTestId("release-vms-clean")?.getAttribute("aria-pressed") === "true",
			"Start clean was not pressed",
		);
		await waitForTestId("release-install");
	},
};

export const ActiveRunsDialog: Story = {
	name: "Release: Active runs dialog — 3 runs are active across acornd, site",
	parameters: releaseStory(releaseFixture({}), "v0.14.4"),
	play: async () => {
		await waitForTestId("release-install");
		await clickWhenEnabled("release-install");
		await waitForTestId("release-runs-dialog");
		await waitForText("3 runs are active across acornd, site. An update restarts the gateway.");
		await waitForTestId("release-install-stop");
	},
};
