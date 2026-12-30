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
