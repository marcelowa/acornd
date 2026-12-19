export interface AnchorRect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface MenuSize {
	width: number;
	height: number;
}

export interface ViewportSize {
	width: number;
	height: number;
}

export interface AnchoredPosition {
	left: number;
	top: number;
	placement: "above" | "below";
}

/** Keep a contextual menu next to its button, flipping above near the bottom edge. */
export function placeAnchoredMenu(
	anchor: AnchorRect,
	size: MenuSize,
	viewport: ViewportSize,
	gap = 6,
	margin = 8,
): AnchoredPosition {
	const maxLeft = Math.max(margin, viewport.width - margin - size.width);
	const left = Math.max(margin, Math.min(anchor.right - size.width, maxLeft));
	const below = anchor.bottom + gap;
	const above = anchor.top - gap - size.height;
	const maxTop = Math.max(margin, viewport.height - margin - size.height);
	let top: number;
	let placement: "above" | "below";
	if (below + size.height <= viewport.height - margin) {
		top = below;
		placement = "below";
	} else if (above >= margin) {
		top = above;
		placement = "above";
	} else {
		top = Math.max(margin, Math.min(below, maxTop));
		placement = "below";
	}
	return { left, top, placement };
}
