import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { findTestId, waitForAnyTestId, waitForTestId } from "../../../storybook/play";
import {
	createEngines,
	supportPreview,
	workspaceVariant,
	workspaces,
	workspacesFixture,
} from "./workspacesFixtures";

const meta = {
	title: "Screens/Workspaces",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function storybook(fixture: FakeGatewayOptions, route: string, workspace: string) {
	return { storybook: { fixture, route, workspace } };
}

function waitForCondition(check: () => boolean, message: string, timeoutMs = 4000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	return new Promise((resolve, reject) => {
		const attempt = () => {
			if (check()) {
				resolve();
				return;
			}
			if (Date.now() >= deadline) {
				reject(new Error(message));
				return;
			}
			window.setTimeout(attempt, 10);
		};
		attempt();
	});
}

function flush(): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, 20));
}

function bodyIncludes(text: string): boolean {
	return (document.body.textContent ?? "").includes(text);
}

async function waitForBodyText(text: string): Promise<void> {
	await waitForCondition(() => bodyIncludes(text), `body text missing "${text}"`);
}

async function waitForTestText(testId: string, text: string): Promise<void> {
	await waitForCondition(() => {
		const element = findTestId(testId);
		return element !== null && (element.textContent ?? "").includes(text);
	}, `data-testid="${testId}" did not contain "${text}"`);
}

function setInputValue(element: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelectValue(element: HTMLSelectElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLSelectElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("change", { bubbles: true }));
}

function findInputByLabel(label: string): HTMLInputElement | null {
	const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("input"));
	return inputs.find((input) => input.getAttribute("aria-label") === label) ?? null;
}

async function fillInputByLabel(label: string, value: string): Promise<void> {
	await waitForCondition(() => findInputByLabel(label) !== null, `input "${label}" is missing`);
	const input = findInputByLabel(label);
	if (input === null) throw new Error(`input "${label}" is missing`);
	await flush();
	setInputValue(input, value);
	await flush();
}

function controlDisabled(element: HTMLElement | null): boolean {
	if (
		element instanceof HTMLButtonElement ||
		element instanceof HTMLInputElement ||
		element instanceof HTMLSelectElement
	) {
		return element.disabled;
	}
	return false;
}

function detailTitleText(): string {
	const compact = document.querySelector<HTMLElement>(".mscreen-head .mtitle");
	const wide = document.querySelector<HTMLElement>(".ws-window .dhead .ttl");
	return (compact ?? wide)?.textContent?.trim() ?? "";
}

function memberContainer(email: string): HTMLElement | null {
	const wide = document.querySelector<HTMLElement>(
		`[data-testid="workspace-member-row"][data-email="${email}"]`,
	);
	if (wide !== null) return wide;
	const label = Array.from(document.querySelectorAll<HTMLElement>(".compact-email")).find(
		(element) => (element.textContent ?? "").trim() === email,
	);
	return label?.parentElement ?? null;
}

function inviteInput(): HTMLInputElement | null {
	const wide = findTestId("workspace-invite");
	if (wide instanceof HTMLInputElement) return wide;
	const compact = findTestId("workspace-invite-input");
	return compact instanceof HTMLInputElement ? compact : null;
}

async function inviteGuest(email: string): Promise<void> {
	await waitForCondition(() => inviteInput() !== null, "invite input did not appear");
	const input = inviteInput();
	if (input === null) throw new Error("invite input did not appear");
	await flush();
	setInputValue(input, email);
	await waitForCondition(() => {
		const wideButton = findTestId("workspace-invite-submit");
		if (wideButton instanceof HTMLButtonElement) return !wideButton.disabled;
		const compactButton = findTestId("workspace-invite");
		return compactButton instanceof HTMLButtonElement && !compactButton.disabled;
	}, "invite button did not enable");
	const wideButton = findTestId("workspace-invite-submit");
	if (wideButton instanceof HTMLButtonElement) {
		wideButton.click();
		return;
	}
	const compactButton = findTestId("workspace-invite");
	if (!(compactButton instanceof HTMLButtonElement)) throw new Error("invite button is missing");
	compactButton.click();
}

async function clickRemoveMember(email: string): Promise<void> {
	await waitForCondition(() => memberContainer(email) !== null, `member ${email} is missing`);
	await flush();
	const compactButton = findTestId(`workspace-remove-${email}`);
	if (compactButton instanceof HTMLButtonElement) {
		compactButton.click();
		return;
	}
	const row = document.querySelector<HTMLElement>(
		`[data-testid="workspace-member-row"][data-email="${email}"]`,
	);
	const wideButton =
		row?.querySelector<HTMLButtonElement>('[data-testid="workspace-remove-member"]') ?? null;
	if (wideButton === null) throw new Error(`Remove button for ${email} is missing`);
	wideButton.click();
}

function privateSwitch(): HTMLElement | null {
	return findTestId("workspace-toggle-private") ?? findTestId("workspace-switch-private");
}

async function waitForList(): Promise<void> {
	await waitForAnyTestId([
		"real-workspace-row",
		"workspace-row-personal",
		"workspace-row-acornd",
	]);
}

export const Loading: Story = {
	name: "Workspaces: Loading — Loading…",
	parameters: storybook(
		workspacesFixture({ overrides: { workspaceListing: { gate: "workspaces-loading" } } }),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForBodyText("Loading…");
	},
};

export const ErrorRetry: Story = {
	name: "Workspaces: Error — gateway is offline, Retry",
	parameters: storybook(
		workspacesFixture({ errors: { workspaceListing: "gateway is offline" } }),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForTestText("workspace-error", "gateway is offline");
		await waitForTestId("workspace-retry");
	},
};

export const Empty: Story = {
	name: "Workspaces: Empty — No workspaces",
	parameters: storybook(
		workspacesFixture({ workspaces: [] }),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForBodyText("No workspaces");
	},
};

export const Ready: Story = {
	name: "Workspaces: Ready — Personal, acornd, site rows and create engines",
	parameters: storybook(workspacesFixture(), "/workspaces?view=workspaces", "personal"),
	play: async () => {
		await waitForList();
	},
};

export const Opening: Story = {
	name: "Workspace: Opening — opening tag and stage pulling image",
	parameters: storybook(
		workspacesFixture({
			workspaces: [
				...workspaces(),
				workspaceVariant("site", "infra", {
					status: "opening",
					stage: "pulling image",
					running: false,
					error: "",
				}),
			],
		}),
		"/w/infra?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForTestId("workspace-title");
		await waitForBodyText("pulling image");
		await waitForBodyText("opening");
	},
};

export const Failed: Story = {
	name: "Workspace: Failed — image pull failed: unauthorized",
	parameters: storybook(
		workspacesFixture({
			workspaces: [
				...workspaces(),
				workspaceVariant("site", "old-site", {
					engine: "bwrap",
					status: "failed",
					stage: "",
					error: "image pull failed: unauthorized",
					running: false,
				}),
			],
		}),
		"/w/old-site?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForTestId("workspace-title");
		await waitForBodyText("image pull failed: unauthorized");
		await waitForBodyText("failed");
	},
};

export const CreateEngines: Story = {
	name: "Create: Engines — microVM downloads on first start, host disabled",
	parameters: storybook(
		workspacesFixture({ engines: createEngines() }),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForTestText("engine-note-microsandbox", "downloads on first start");
		await waitForCondition(() => {
			const host = findTestId("create-engine-host");
			return host instanceof HTMLButtonElement && host.disabled;
		}, "host engine was not disabled");
	},
};

export const CreateHidden: Story = {
	name: "Create: Hidden — can_make_room off",
	parameters: storybook(
		workspacesFixture({
			workspaceStates: { personal: { can: { makeRoom: false } } },
		}),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForList();
		await waitForCondition(
			() =>
				findTestId("create-workspace") === null &&
				findTestId("create-engine-bwrap") === null,
			"create form is still visible",
		);
	},
};

export const CreateConflict: Story = {
	name: "Create: Conflict — workspace docs already exists",
	parameters: storybook(
		workspacesFixture({ errors: { createWorkspace: "workspace docs already exists" } }),
		"/workspaces?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForList();
		await fillInputByLabel("New workspace name", "docs");
		const create = await waitForTestId("create-workspace");
		create.click();
		await waitForTestText("workspace-error", "workspace docs already exists");
		await waitForCondition(
			() => findInputByLabel("New workspace name")?.value === "docs",
			"create input did not keep docs",
		);
	},
};

export const PersonalWorkspace: Story = {
	name: "Workspace: Personal — Forget workspace disabled",
	parameters: storybook(
		workspacesFixture({
			workspaces: workspaces().filter((workspace) => workspace.name === "personal"),
		}),
		"/w/personal?view=workspaces",
		"personal",
	),
	play: async () => {
		await waitForTestId("workspace-title");
		await waitForCondition(() => {
			const forget = findTestId("forget-workspace");
			if (forget === null) return findTestId("workspace-detail") !== null;
			return forget instanceof HTMLButtonElement && forget.disabled;
		}, "Forget workspace was not disabled");
	},
};

export const DetailReady: Story = {
	name: "Workspace: Detail ready — acornd members, Download bundle",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		await waitForTestText("workspace-download-bundle", "Download bundle");
	},
};

export const ShareBundleMobileHost: Story = {
	name: "Workspace: Share bundle — mobile host shows Share bundle",
	globals: { host: "mobile" },
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		await waitForTestText("workspace-download-bundle", "Share bundle");
	},
};

export const GuestReadOnly: Story = {
	name: "Workspace: Guest read-only — read-only tag, owner adds and removes guests",
	parameters: storybook(
		workspacesFixture({
			workspaces: workspaces().map((workspace) =>
				workspace.name === "acornd" ? { ...workspace, can_administer: false } : workspace,
			),
		}),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		await waitForBodyText("read-only");
		await waitForBodyText("The room's owner adds and removes guests.");
		await waitForCondition(
			() =>
				findTestId("workspace-invite") === null &&
				findTestId("workspace-invite-input") === null,
			"invite controls are visible to a guest",
		);
	},
};

export const TitleDirty: Story = {
	name: "Workspace title: Dirty — Acorn Console, Save enabled",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		const title = await waitForTestId("workspace-title");
		await flush();
		if (!(title instanceof HTMLInputElement))
			throw new Error("workspace title is not editable");
		setInputValue(title, "Acorn Console");
		await flush();
		await waitForCondition(() => {
			const input = findTestId("workspace-title");
			if (!(input instanceof HTMLInputElement) || input.value !== "Acorn Console")
				return false;
			if (findTestId("workspace-detail") !== null) {
				const save = findTestId("workspace-save");
				return save instanceof HTMLButtonElement && !save.disabled;
			}
			return findTestId("workspace-title-dirty") !== null;
		}, "title did not become dirty");
	},
};

export const TitleSaved: Story = {
	name: "Workspace title: Saved — Acorn Console, unsaved cleared",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		const title = await waitForTestId("workspace-title");
		await flush();
		if (!(title instanceof HTMLInputElement))
			throw new Error("workspace title is not editable");
		setInputValue(title, "Acorn Console");
		await flush();
		const save = await waitForTestId("workspace-save");
		if (!(save instanceof HTMLButtonElement)) throw new Error("Save is not a button");
		await waitForCondition(() => !save.disabled, "Save did not enable");
		save.click();
		await waitForCondition(
			() =>
				detailTitleText() === "Acorn Console" &&
				(findTestId("workspace-detail") !== null ||
					findTestId("workspace-title-dirty") === null),
			"title was not saved",
		);
	},
};

export const NetworkOff: Story = {
	name: "Workspace network: Off — private networks hidden, no network note",
	parameters: storybook(
		workspacesFixture({
			workspaces: workspaces().map((workspace) =>
				workspace.name === "acornd"
					? { ...workspace, network: "off", private: true }
					: workspace,
			),
		}),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		await waitForTestId("workspace-title");
		await waitForBodyText("no network at all: nothing to install, nothing to fetch");
		await waitForCondition(
			() =>
				findTestId("workspace-toggle-private") === null &&
				findTestId("workspace-switch-private") === null,
			"private networks control is visible while network is off",
		);
	},
};

export const UpdatesInFlight: Story = {
	name: "Workspace updates: In flight — engine, network and private disabled",
	parameters: storybook(
		workspacesFixture({ overrides: { updateWorkspace: { gate: "workspace-updates" } } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		await waitForCondition(
			() => findTestId("workspace-engine") instanceof HTMLSelectElement,
			"engine select did not appear",
		);
		const engine = findTestId("workspace-engine");
		if (!(engine instanceof HTMLSelectElement)) throw new Error("engine select is missing");
		await flush();
		setSelectValue(engine, "youki");
		await flush();
		const networkOff = await waitForTestId("workspace-network-off");
		networkOff.click();
		await flush();
		const privateToggle = privateSwitch();
		if (privateToggle === null) throw new Error("private switch is missing");
		privateToggle.click();
		await waitForCondition(
			() =>
				controlDisabled(findTestId("workspace-engine")) &&
				controlDisabled(findTestId("workspace-network-off")) &&
				controlDisabled(findTestId("workspace-network-on")) &&
				controlDisabled(privateSwitch()),
			"workspace update controls did not disable",
		);
	},
};

export const ImageApplying: Story = {
	name: "Workspace image: Applying — Applying…",
	parameters: storybook(
		workspacesFixture({ overrides: { updateWorkspace: { gate: "workspace-image" } } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		const image = await waitForTestId("workspace-image");
		if (!(image instanceof HTMLInputElement)) throw new Error("image input is missing");
		await flush();
		setInputValue(image, "alpine:3");
		await flush();
		const apply = await waitForTestId("workspace-image-apply");
		if (!(apply instanceof HTMLButtonElement)) throw new Error("Apply is not a button");
		await waitForCondition(() => !apply.disabled, "Apply did not enable");
		apply.click();
		await waitForTestText("workspace-image-outcome", "Applying…");
	},
};

export const ImageApplied: Story = {
	name: "Workspace image: Applied — Applied, takes effect at the next sandbox",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		const image = await waitForTestId("workspace-image");
		if (!(image instanceof HTMLInputElement)) throw new Error("image input is missing");
		await flush();
		setInputValue(image, "alpine:3");
		await flush();
		const apply = await waitForTestId("workspace-image-apply");
		if (!(apply instanceof HTMLButtonElement)) throw new Error("Apply is not a button");
		await waitForCondition(() => !apply.disabled, "Apply did not enable");
		apply.click();
		await waitForTestText(
			"workspace-image-outcome",
			"Applied — takes effect at the next sandbox",
		);
	},
};

export const ImageRefused: Story = {
	name: "Workspace image: Refused — update failed: image not found",
	parameters: storybook(
		workspacesFixture({ errors: { updateWorkspace: "update failed: image not found" } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		const image = await waitForTestId("workspace-image");
		if (!(image instanceof HTMLInputElement)) throw new Error("image input is missing");
		await flush();
		setInputValue(image, "missing:latest");
		await flush();
		const apply = await waitForTestId("workspace-image-apply");
		if (!(apply instanceof HTMLButtonElement)) throw new Error("Apply is not a button");
		await waitForCondition(() => !apply.disabled, "Apply did not enable");
		apply.click();
		await waitForTestText("workspace-image-outcome", "Refused: update failed: image not found");
	},
};

export const SupportPreviewPanel: Story = {
	name: "Support: Preview — files, redactions and warning",
	parameters: storybook(
		workspacesFixture({
			supportPreview: supportPreview({ warnings: ["worker.log was trimmed"] }),
		}),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		const preview = await waitForTestId("workspace-support-preview");
		preview.click();
		await waitForTestText("workspace-support-panel", "workspace/state.json");
		await waitForTestText("workspace-support-panel", "secret values");
		await waitForTestText("workspace-support-panel", "worker.log was trimmed");
	},
};

export const SupportReceipt: Story = {
	name: "Support: Receipt — bundle path /tmp/acornd-support-acornd.tar.gz",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		const download = await waitForTestId("workspace-download-bundle");
		download.click();
		await waitForTestText("workspace-support-path", "/tmp/acornd-support-acornd.tar.gz");
	},
};

export const SupportSharedReceipt: Story = {
	name: "Support: Shared receipt — Shared bundle receipt",
	globals: { host: "mobile" },
	parameters: storybook(
		workspacesFixture({ supportReceipt: { kind: "shared" } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		const preview = await waitForTestId("workspace-support-preview");
		preview.click();
		await waitForTestId("workspace-support-panel");
		const sheetShare = findTestId("workspace-support-share");
		if (sheetShare instanceof HTMLButtonElement) {
			sheetShare.click();
		} else {
			const download = await waitForTestId("workspace-download-bundle");
			download.click();
		}
		await waitForCondition(
			() =>
				["workspace-support-sheet-path", "workspace-support-path"].some((testId) =>
					(findTestId(testId)?.textContent ?? "").includes("Shared bundle"),
				),
			"shared receipt did not appear",
		);
	},
};

export const MemberAdded: Story = {
	name: "Member: Added — new@example.com guest",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		await inviteGuest("new@example.com");
		await waitForCondition(
			() => (memberContainer("new@example.com")?.textContent ?? "").includes("guest"),
			"new guest did not appear",
		);
	},
};

export const MemberRemoved: Story = {
	name: "Member: Removed — sofia@example.com gone, owner remains",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		await clickRemoveMember("sofia@example.com");
		await waitForCondition(
			() =>
				memberContainer("sofia@example.com") === null &&
				memberContainer("marcelo@waisman.dev") !== null,
			"sofia was not removed",
		);
	},
};

export const MemberAddRefused: Story = {
	name: "Member: Add refused — new@example.com is not in People",
	parameters: storybook(
		workspacesFixture({
			errors: {
				addWorkspaceMember:
					"new@example.com is not in People: ask the install's admin to add them first",
			},
		}),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		await inviteGuest("new@example.com");
		await waitForTestText("workspace-invite-error", "new@example.com is not in People");
	},
};

export const MemberRemoveRefused: Story = {
	name: 'Member: Remove refused — no workspace "acornd"',
	parameters: storybook(
		workspacesFixture({ errors: { removeWorkspaceMember: 'no workspace "acornd"' } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		await clickRemoveMember("sofia@example.com");
		await waitForTestText("workspace-error", 'no workspace "acornd"');
		await waitForCondition(
			() => memberContainer("sofia@example.com") !== null,
			"sofia disappeared after a refused removal",
		);
	},
};

export const ForgetRoom: Story = {
	name: "Forget room: Site selected after acornd",
	parameters: storybook(workspacesFixture(), "/w/acornd?view=workspaces", "acornd"),
	play: async () => {
		const forget = await waitForTestId("forget-workspace");
		forget.click();
		await waitForCondition(
			() =>
				detailTitleText() === "site" &&
				document.querySelector(
					'[data-testid="real-workspace-row"][data-workspace="acornd"]',
				) === null,
			"forget did not select site",
		);
	},
};

export const ForgetRoomRefused: Story = {
	name: "Forget room: Refused — room is still running",
	parameters: storybook(
		workspacesFixture({ errors: { removeWorkspace: "room is still running" } }),
		"/w/acornd?view=workspaces",
		"acornd",
	),
	play: async () => {
		const forget = await waitForTestId("forget-workspace");
		forget.click();
		await waitForTestText("workspace-error", "room is still running");
		await waitForCondition(
			() => detailTitleText() === "acornd",
			"forget changed the selected workspace after refusal",
		);
	},
};
