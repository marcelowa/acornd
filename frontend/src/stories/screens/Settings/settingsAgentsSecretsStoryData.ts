import type { AgentSummaryView, AgentsData, SecretMeta, SecretsAnswer } from "../../../bridge";
import {
	defaultGateways,
	defaultSlice8AgentsData,
	defaultSlice8Engines,
	defaultSlice8Secrets,
	type FakeGatewayOptions,
} from "../../../storybook/fakeGateway";
import { waitForTestId } from "../../../storybook/play";

export const SETTINGS_WORKSPACE = "acornd";

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** Story fixture shared by the Agents and Secrets settings panes across all host axes. */
export function baseFixture(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		gateways: defaultGateways,
		activeId: defaultGateways[0]?.id ?? "coding",
		session: { setup: false, signedIn: true, email: "marcelo@waisman.dev" },
		...overrides,
	};
}

function settingsStoryOptions(pane: "agents" | "secrets", fixture: FakeGatewayOptions) {
	return {
		storybook: {
			fixture,
			route: `/settings/${pane}?workspace=${SETTINGS_WORKSPACE}`,
			query: { view: "settings" },
			workspace: SETTINGS_WORKSPACE,
		},
	};
}

export function agentsStory(overrides: FakeGatewayOptions = {}) {
	return settingsStoryOptions("agents", baseFixture(overrides));
}

export function secretsStory(overrides: FakeGatewayOptions = {}) {
	return settingsStoryOptions("secrets", baseFixture(overrides));
}

function generalAgent(): AgentSummaryView {
	const agent = defaultSlice8AgentsData.agents.find((item) => item.name === "general");
	if (agent === undefined) throw new Error("default agent fixture is missing general");
	return clone(agent);
}

export const agentsEmptySectionsData: AgentsData = (() => {
	const general = generalAgent();
	return {
		defaults: [],
		skills: [],
		agents: [
			{
				...general,
				resolved: {
					...general.resolved,
					skills: [],
					guards: [],
					layers: [],
					instructions: undefined,
				},
			},
		],
	};
})();

function defaultSecret(list: SecretMeta[], name: string): SecretMeta {
	const secret = list.find((item) => item.name === name);
	if (secret === undefined) throw new Error(`default secret fixture is missing ${name}`);
	return clone(secret);
}

function rebuildSecrets(
	workspace: SecretsAnswer["workspace"],
	global: SecretMeta[],
	own: SecretMeta[],
): SecretsAnswer {
	const normalizedGlobal = global
		.map((secret) => ({
			...secret,
			overrides: false,
			overridden: false,
			source: undefined,
		}))
		.sort((left, right) => left.name.localeCompare(right.name));
	const normalizedOwn = own
		.map((secret) => ({
			...secret,
			overrides: false,
			overridden: false,
			source: undefined,
		}))
		.sort((left, right) => left.name.localeCompare(right.name));
	const ownNames = new Set(normalizedOwn.map((secret) => secret.name));
	const globalNames = new Set(normalizedGlobal.map((secret) => secret.name));
	for (const secret of normalizedGlobal) secret.overridden = ownNames.has(secret.name);
	for (const secret of normalizedOwn) secret.overrides = globalNames.has(secret.name);
	const effective: SecretMeta[] = [];
	for (const secret of normalizedGlobal) {
		if (secret.overridden === true) continue;
		effective.push({ ...secret, source: "global" });
	}
	for (const secret of normalizedOwn) effective.push({ ...secret, source: "workspace" });
	return { workspace, global: normalizedGlobal, own: normalizedOwn, effective };
}

export const secretsOverriddenFixture: SecretsAnswer = (() => {
	const workspace = clone(defaultSlice8Secrets.workspace);
	const workspacePath = workspace?.path ?? "";
	const global = defaultSlice8Secrets.global.map((secret) => clone(secret));
	const own = [defaultSecret(defaultSlice8Secrets.own, "NPM_TOKEN")];
	const github = defaultSecret(defaultSlice8Secrets.global, "GITHUB_TOKEN");
	own.push({
		...github,
		scope: "workspace",
		workspace: workspacePath,
	});
	return rebuildSecrets(workspace, global, own);
})();

export const secretsRestartFixture: SecretsAnswer = (() => {
	const workspace = clone(defaultSlice8Secrets.workspace);
	const global = defaultSlice8Secrets.global.map((secret) => clone(secret));
	const own = defaultSlice8Secrets.own.map((secret) =>
		secret.name === "NPM_TOKEN"
			? { ...clone(secret), restartKind: "worker" as const }
			: clone(secret),
	);
	return rebuildSecrets(workspace, global, own);
})();

export const secretsMultiLocationFixture: SecretsAnswer = (() => {
	const workspace = clone(defaultSlice8Secrets.workspace);
	const global = defaultSlice8Secrets.global.map((secret) => clone(secret));
	const github = global.find((secret) => secret.name === "GITHUB_TOKEN");
	if (github !== undefined) {
		github.substitution = { headers: true, query: true, body: true };
	}
	const own = defaultSlice8Secrets.own.map((secret) => clone(secret));
	return rebuildSecrets(workspace, global, own);
})();

export const secretsSingleSecretFixture: SecretsAnswer = (() => {
	const workspace = clone(defaultSlice8Secrets.workspace);
	const own = [defaultSecret(defaultSlice8Secrets.own, "NPM_TOKEN")];
	return rebuildSecrets(workspace, [], own);
})();

export const envEngines = defaultSlice8Engines.map((engine) =>
	engine.name === "bwrap" ? { ...engine, substitutes: false } : { ...engine },
);

export async function fillTestId(testId: string, value: string): Promise<void> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement)) {
		throw new Error(`data-testid="${testId}" is not an input`);
	}
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

export function waitForCondition(
	predicate: () => boolean,
	description: string,
	timeoutMs = 3000,
): Promise<void> {
	if (predicate()) return Promise.resolve();
	const started = Date.now();
	return new Promise((resolve, reject) => {
		const tick = (): void => {
			if (predicate()) {
				resolve();
				return;
			}
			if (Date.now() - started > timeoutMs) {
				reject(new Error(`${description} did not become true within ${timeoutMs}ms`));
				return;
			}
			window.setTimeout(tick, 10);
		};
		window.setTimeout(tick, 0);
	});
}

export function waitForText(text: string, timeoutMs = 3000): Promise<void> {
	if (document.body.textContent?.includes(text) === true) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const observer = new MutationObserver(() => {
			if (document.body.textContent?.includes(text) !== true) return;
			window.clearTimeout(timer);
			observer.disconnect();
			resolve();
		});
		const timer = window.setTimeout(() => {
			observer.disconnect();
			reject(new Error(`text "${text}" did not appear within ${timeoutMs}ms`));
		}, timeoutMs);
		observer.observe(document.documentElement, {
			subtree: true,
			childList: true,
			characterData: true,
		});
	});
}

export async function scrollIntoViewTestId(
	testId: string,
	block: ScrollLogicalPosition = "start",
): Promise<HTMLElement> {
	const element = await waitForTestId(testId);
	element.scrollIntoView({ block });
	return element;
}

export function waitForSettled(ms = 50): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}
