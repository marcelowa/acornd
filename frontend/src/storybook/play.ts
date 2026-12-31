export interface TestIdOptions {
	root?: ParentNode;
	timeoutMs?: number;
}

function findIn(root: ParentNode, testId: string): HTMLElement | null {
	const found = root.querySelector(`[data-testid="${testId}"]`);
	return found instanceof HTMLElement ? found : null;
}

export function findTestId(testId: string, options: TestIdOptions = {}): HTMLElement | null {
	return findIn(options.root ?? document, testId);
}

/** Wait for a real product control, including overlays portalled outside the story canvas. */
export function waitForTestId(testId: string, options: TestIdOptions = {}): Promise<HTMLElement> {
	const root = options.root ?? document;
	const existing = findIn(root, testId);
	if (existing !== null) return Promise.resolve(existing);
	const timeoutMs = options.timeoutMs ?? 3000;
	return new Promise((resolve, reject) => {
		const observeRoot = root instanceof Document ? root.documentElement : root;
		const observer = new MutationObserver(() => {
			const found = findIn(root, testId);
			if (found === null) return;
			window.clearTimeout(timer);
			observer.disconnect();
			resolve(found);
		});
		const timer = window.setTimeout(() => {
			observer.disconnect();
			reject(new Error(`data-testid="${testId}" did not appear within ${timeoutMs}ms`));
		}, timeoutMs);
		observer.observe(observeRoot, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-testid"],
		});
	});
}

/** Open a real control through its data-testid instead of adding story-only state hooks. */
export async function clickTestId(
	testId: string,
	options: TestIdOptions = {},
): Promise<HTMLElement> {
	const element = await waitForTestId(testId, options);
	element.click();
	return element;
}

/** Wait until any of the listed real controls appears; useful when wide and compact differ. */
export function waitForAnyTestId(
	testIds: string[],
	options: TestIdOptions = {},
): Promise<HTMLElement> {
	const root = options.root ?? document;
	for (const testId of testIds) {
		const existing = findIn(root, testId);
		if (existing !== null) return Promise.resolve(existing);
	}
	const timeoutMs = options.timeoutMs ?? 3000;
	return new Promise((resolve, reject) => {
		const observeRoot = root instanceof Document ? root.documentElement : root;
		const observer = new MutationObserver(() => {
			for (const testId of testIds) {
				const found = findIn(root, testId);
				if (found === null) continue;
				window.clearTimeout(timer);
				observer.disconnect();
				resolve(found);
				return;
			}
		});
		const timer = window.setTimeout(() => {
			observer.disconnect();
			reject(
				new Error(
					`none of data-testid="${testIds.join('", "')}" appeared within ${timeoutMs}ms`,
				),
			);
		}, timeoutMs);
		observer.observe(observeRoot, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-testid"],
		});
	});
}

export function waitFor<T>(probe: () => T | null, label: string, timeoutMs = 4000): Promise<T> {
	const started = Date.now();
	return new Promise<T>((resolve, reject) => {
		const check = (): void => {
			const found = probe();
			if (found !== null) {
				resolve(found);
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				reject(new Error(label));
				return;
			}
			window.setTimeout(check, 20);
		};
		check();
	});
}

export function waitUntil(probe: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
	return waitFor(() => (probe() ? document.documentElement : null), label, timeoutMs).then(
		() => undefined,
	);
}

export async function fillTestId(
	testId: string,
	value: string,
): Promise<HTMLInputElement | HTMLTextAreaElement> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
		throw new Error(`data-testid="${testId}" is not a text field`);
	}
	const descriptor =
		element instanceof HTMLInputElement
			? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
			: Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
	if (descriptor?.set === undefined) {
		throw new Error(`data-testid="${testId}" has no native value setter`);
	}
	descriptor.set.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
	return element;
}

export async function waitForEnabled(testId: string): Promise<HTMLElement> {
	return waitFor(() => {
		const found = findTestId(testId);
		if (found === null) return null;
		if (
			(found instanceof HTMLButtonElement ||
				found instanceof HTMLInputElement ||
				found instanceof HTMLTextAreaElement) &&
			found.disabled
		) {
			return null;
		}
		return found;
	}, `enabled data-testid="${testId}" did not appear`);
}

export async function clickEnabledTestId(testId: string): Promise<void> {
	const element = await waitForEnabled(testId);
	element.click();
}

export function findButtonIn(testId: string, text: string): HTMLButtonElement | null {
	const root = findTestId(testId);
	if (root === null) return null;
	for (const button of root.querySelectorAll("button")) {
		if (button instanceof HTMLButtonElement && button.textContent?.trim() === text) {
			return button;
		}
	}
	return null;
}

export async function clickDialogButton(dialogTestId: string, text: string): Promise<void> {
	const button = await waitFor(
		() => findButtonIn(dialogTestId, text),
		`button "${text}" in ${dialogTestId} did not appear`,
	);
	button.click();
}

export async function waitForTestIdText(testId: string, text: string): Promise<void> {
	await waitFor(() => {
		const found = findTestId(testId);
		if (found === null || found.textContent?.includes(text) !== true) return null;
		return found;
	}, `text "${text}" in data-testid="${testId}" did not appear`);
}

export async function waitForDialogText(dialogTestId: string, text: string): Promise<void> {
	await waitFor(() => {
		const root = findTestId(dialogTestId);
		if (root === null || root.textContent?.includes(text) !== true) return null;
		return root;
	}, `text "${text}" in ${dialogTestId} did not appear`);
}

export async function waitUntilGone(testId: string): Promise<void> {
	await waitUntil(() => findTestId(testId) === null, `data-testid="${testId}" did not disappear`);
}

export type HoldableMethod =
	| "startProviderLogin"
	| "answerProviderAuth"
	| "answerSecretRequest"
	| "uploadAttachmentFile"
	| "verifySession"
	| "verifySessionPasskey";

/**
 * Replacing just the one call a story waits on keeps the dialog or upload in its in-flight state
 * without adding a second bridge.
 */
export function holdBridgeMethod(method: HoldableMethod): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("the story bridge is not installed");
	const pending = (): Promise<never> => new Promise<never>(() => undefined);
	switch (method) {
		case "startProviderLogin":
			bridge.startProviderLogin = () => pending();
			return;
		case "answerProviderAuth":
			bridge.answerProviderAuth = () => pending();
			return;
		case "answerSecretRequest":
			bridge.answerSecretRequest = () => pending();
			return;
		case "uploadAttachmentFile":
			bridge.uploadAttachmentFile = () => pending();
			return;
		case "verifySession":
			bridge.verifySession = () => pending();
			return;
		case "verifySessionPasskey":
			bridge.verifySessionPasskey = () => pending();
			return;
	}
}
