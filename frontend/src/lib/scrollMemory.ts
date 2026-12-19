export interface ScrollState {
	entries: Array<{ top: number; left: number }>;
}

function scrollables(root: HTMLElement): HTMLElement[] {
	const list: HTMLElement[] = [];
	if (root.matches(".pane-b, .mscroll, .mproviders")) list.push(root);
	for (const node of root.querySelectorAll<HTMLElement>(".pane-b, .mscroll, .mproviders")) {
		list.push(node);
	}
	return list;
}

export function captureScrollState(root: HTMLElement | null): ScrollState | undefined {
	if (root === null) return undefined;
	return {
		entries: scrollables(root).map((node) => ({
			top: node.scrollTop,
			left: node.scrollLeft,
		})),
	};
}

export function restoreScrollState(root: HTMLElement | null, state: ScrollState | undefined): void {
	if (root === null || state === undefined) return;
	const nodes = scrollables(root);
	for (let index = 0; index < nodes.length && index < state.entries.length; index += 1) {
		const node = nodes[index];
		const saved = state.entries[index];
		if (node === undefined || saved === undefined) continue;
		node.scrollTop = saved.top;
		node.scrollLeft = saved.left;
	}
}
