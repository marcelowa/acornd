export async function waitUntil(
	check: () => boolean,
	message: string,
	timeoutMs = 15000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 30);
		});
	}
	throw new Error(message);
}

export async function waitForSelectorState(
	selector: string,
	state: string,
	timeoutMs = 15000,
): Promise<void> {
	await waitUntil(
		() => document.querySelector(selector)?.getAttribute("data-state") === state,
		`${selector} did not reach data-state="${state}"`,
		timeoutMs,
	);
}
