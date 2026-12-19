export interface KeyboardRect {
	top: number;
	height: number;
}

export interface KeyboardGeometry {
	layoutHeight: number;
	visualHeight: number;
	visualOffsetTop?: number | undefined;
	baselineHeight?: number | undefined;
	keyboardRect?: KeyboardRect | null | undefined;
	envInset?: number | undefined;
}

export interface KeyboardFrame {
	mode: "none" | "resize" | "visual" | "overlay";
	inset: number;
	visibleTop: number;
	visibleBottom: number;
}

const MIN_INSET = 1;
const FOCUS_MARGIN = 12;

function clampInset(value: number, layoutHeight: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(layoutHeight, value));
}

/**
 * Work out the visible band and the extra bottom padding for the current keyboard mode.
 * A resized webview already excludes the keyboard; padding again would double the inset.
 */
export function keyboardFrame(geometry: KeyboardGeometry): KeyboardFrame {
	const layoutHeight = Math.max(0, geometry.layoutHeight);
	const visualHeight = Math.max(
		0,
		Math.min(geometry.visualHeight, layoutHeight === 0 ? geometry.visualHeight : layoutHeight),
	);
	const offsetTop = Math.max(0, geometry.visualOffsetTop ?? 0);
	const baseline =
		geometry.baselineHeight !== undefined && geometry.baselineHeight > 0
			? geometry.baselineHeight
			: layoutHeight;
	const resized = layoutHeight < baseline - MIN_INSET && visualHeight >= layoutHeight - MIN_INSET;
	if (resized) {
		return {
			mode: "resize",
			inset: 0,
			visibleTop: offsetTop,
			visibleBottom: Math.min(layoutHeight, offsetTop + visualHeight),
		};
	}
	const visualInset = Math.max(0, layoutHeight - visualHeight);
	if (visualInset > MIN_INSET) {
		return {
			mode: "visual",
			inset: visualInset,
			visibleTop: offsetTop,
			visibleBottom: Math.min(layoutHeight, offsetTop + visualHeight),
		};
	}
	const rect = geometry.keyboardRect;
	const rectInset =
		rect !== null &&
		rect !== undefined &&
		rect.height > 0 &&
		rect.top >= 0 &&
		rect.top < layoutHeight
			? clampInset(layoutHeight - rect.top, layoutHeight)
			: 0;
	const envInset = clampInset(geometry.envInset ?? 0, layoutHeight);
	const overlayInset = Math.max(rectInset, envInset);
	if (overlayInset > MIN_INSET) {
		return {
			mode: "overlay",
			inset: overlayInset,
			visibleTop: offsetTop,
			visibleBottom: Math.max(offsetTop, layoutHeight - overlayInset),
		};
	}
	return {
		mode: "none",
		inset: 0,
		visibleTop: offsetTop,
		visibleBottom: Math.min(layoutHeight, offsetTop + visualHeight),
	};
}

export interface FieldRect {
	top: number;
	bottom: number;
	height: number;
}

/** How far to scroll so the whole field sits inside the visible band, with a margin. */
export function fieldScrollDelta(
	rect: FieldRect,
	frame: Pick<KeyboardFrame, "visibleTop" | "visibleBottom">,
	margin = FOCUS_MARGIN,
): number {
	const top = frame.visibleTop + margin;
	const bottom = frame.visibleBottom - margin;
	if (bottom <= top) return 0;
	if (rect.height >= bottom - top) return rect.top - top;
	if (rect.bottom > bottom) return rect.bottom - bottom;
	if (rect.top < top) return rect.top - top;
	return 0;
}

interface VirtualKeyboardLike extends EventTarget {
	boundingRect?: DOMRectReadOnly;
	overlaysContent?: boolean;
}

function virtualKeyboardOf(nav: Navigator): VirtualKeyboardLike | null {
	const value = (nav as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard;
	return value ?? null;
}

function editableField(target: EventTarget | null): HTMLElement | null {
	if (!(target instanceof HTMLElement)) return null;
	if (target instanceof HTMLInputElement) {
		if (target.type === "hidden" || target.type === "file") return null;
		return target;
	}
	if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return target;
	if (target.isContentEditable) return target;
	return null;
}

function readEnvKeyboardInset(doc: Document): number {
	const probe = doc.createElement("div");
	probe.setAttribute("aria-hidden", "true");
	probe.style.cssText =
		"position:fixed;visibility:hidden;pointer-events:none;width:0;height:env(keyboard-inset-height, 0px);";
	doc.documentElement.appendChild(probe);
	const value = Number.parseFloat(doc.defaultView?.getComputedStyle(probe).height ?? "0");
	probe.remove();
	return Number.isFinite(value) ? value : 0;
}

function scrollableAncestor(element: Element, doc: Document): HTMLElement | null {
	let node = element.parentElement;
	while (node !== null && node !== doc.documentElement) {
		const style = doc.defaultView?.getComputedStyle(node);
		const overflowY = style?.overflowY ?? "";
		if (
			(overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
			node.scrollHeight > node.clientHeight + 1
		) {
			return node;
		}
		node = node.parentElement;
	}
	const scrolling = doc.scrollingElement;
	if (scrolling instanceof HTMLElement && scrolling.scrollHeight > scrolling.clientHeight + 1) {
		return scrolling;
	}
	return null;
}

function scrollFieldIntoView(element: HTMLElement, frame: KeyboardFrame, doc: Document): void {
	for (let pass = 0; pass < 3; pass += 1) {
		const rect = element.getBoundingClientRect();
		const delta = fieldScrollDelta(
			{ top: rect.top, bottom: rect.bottom, height: rect.height },
			frame,
		);
		if (Math.abs(delta) < 0.5) return;
		const scroller = scrollableAncestor(element, doc);
		if (scroller === null) return;
		const before = scroller.scrollTop;
		scroller.scrollTop += delta;
		if (Math.abs(scroller.scrollTop - before) < 0.5) return;
	}
}

/**
 * Keep the focused field above a native or overlay keyboard and publish the extra bottom
 * padding as --keyboard-inset. Install once at the app root.
 */
export function installFocusedFieldVisibility(
	doc: Document = document,
	win: Window = window,
): () => void {
	const nav = win.navigator;
	const vk = virtualKeyboardOf(nav);
	let focused: HTMLElement | null = null;
	let baselineHeight = win.innerHeight;
	let lastWidth = win.innerWidth;
	let scheduled = false;
	let disposed = false;

	const measure = (): KeyboardFrame => {
		const layoutHeight = win.innerHeight;
		if (win.innerWidth !== lastWidth) {
			lastWidth = win.innerWidth;
			baselineHeight = layoutHeight;
		}
		if (layoutHeight > baselineHeight) baselineHeight = layoutHeight;
		const viewport = win.visualViewport;
		const visualHeight = viewport?.height ?? layoutHeight;
		const visualOffsetTop = viewport?.offsetTop ?? 0;
		const rect = vk?.boundingRect;
		const keyboardRect =
			rect !== undefined && rect.height > 0 ? { top: rect.top, height: rect.height } : null;
		const baseGeometry = {
			layoutHeight,
			visualHeight,
			visualOffsetTop,
			baselineHeight,
			keyboardRect,
		};
		let frame = keyboardFrame(baseGeometry);
		if (
			keyboardRect !== null &&
			keyboardRect.height > 0 &&
			frame.mode !== "resize" &&
			frame.mode !== "visual" &&
			vk !== null &&
			vk.overlaysContent !== true
		) {
			vk.overlaysContent = true;
		}
		const envInset = readEnvKeyboardInset(doc);
		if (envInset > 0) frame = keyboardFrame({ ...baseGeometry, envInset });
		return frame;
	};

	const sync = (): void => {
		if (disposed) return;
		const frame = measure();
		doc.documentElement.style.setProperty("--keyboard-inset", `${frame.inset}px`);
		if (focused !== null && focused.isConnected) {
			scrollFieldIntoView(focused, frame, doc);
		}
	};

	const schedule = (): void => {
		if (disposed || scheduled) return;
		scheduled = true;
		const run = (): void => {
			scheduled = false;
			sync();
		};
		if (typeof win.requestAnimationFrame === "function") {
			win.requestAnimationFrame(run);
		} else {
			win.setTimeout(run, 0);
		}
	};

	const onFocus = (event: FocusEvent): void => {
		const field = editableField(event.target);
		if (field === null) return;
		focused = field;
		sync();
		schedule();
	};
	const onFocusOut = (event: FocusEvent): void => {
		if (editableField(event.target) === focused) focused = null;
	};
	const onInput = (event: Event): void => {
		if (editableField(event.target) !== null) sync();
	};
	const onResize = (): void => schedule();
	const onViewport = (): void => schedule();
	const onGeometry = (): void => schedule();

	doc.addEventListener("focusin", onFocus, true);
	doc.addEventListener("focusout", onFocusOut, true);
	doc.addEventListener("input", onInput, true);
	win.addEventListener("resize", onResize);
	win.addEventListener("orientationchange", onResize);
	win.visualViewport?.addEventListener("resize", onViewport);
	win.visualViewport?.addEventListener("scroll", onViewport);
	vk?.addEventListener("geometrychange", onGeometry);
	sync();

	return () => {
		disposed = true;
		doc.removeEventListener("focusin", onFocus, true);
		doc.removeEventListener("focusout", onFocusOut, true);
		doc.removeEventListener("input", onInput, true);
		win.removeEventListener("resize", onResize);
		win.removeEventListener("orientationchange", onResize);
		win.visualViewport?.removeEventListener("resize", onViewport);
		win.visualViewport?.removeEventListener("scroll", onViewport);
		vk?.removeEventListener("geometrychange", onGeometry);
		doc.documentElement.style.removeProperty("--keyboard-inset");
	};
}
