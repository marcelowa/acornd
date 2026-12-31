import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { registerBackCloser } from "../backStack";
import { anchorInFrame, placeAnchoredMenu, type AnchorRect, type FrameRect } from "../lib/anchor";

function fixedContainingFrame(menu: HTMLElement): FrameRect {
	for (
		let node = menu.parentElement;
		node !== null && node !== document.body && node !== document.documentElement;
		node = node.parentElement
	) {
		const style = window.getComputedStyle(node);
		const containsFixed =
			style.transform !== "none" ||
			style.perspective !== "none" ||
			style.filter !== "none" ||
			style.backdropFilter !== "none" ||
			style.contain.includes("layout") ||
			style.contain.includes("paint") ||
			style.willChange.includes("transform") ||
			style.willChange.includes("perspective") ||
			style.willChange.includes("filter");
		if (!containsFixed) continue;
		const rect = node.getBoundingClientRect();
		return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
	}
	return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

export function AnchoredMenu({
	anchor,
	label,
	testId,
	onClose,
	width = 236,
	children,
}: {
	anchor: AnchorRect;
	label: string;
	testId?: string | undefined;
	onClose: () => void;
	width?: number | undefined;
	children: ReactNode;
}) {
	const menuRef = useRef<HTMLDivElement>(null);
	const closeRef = useRef(onClose);
	closeRef.current = onClose;
	const [position, setPosition] = useState<{
		left: number;
		top: number;
		placement: "above" | "below";
	} | null>(null);

	useLayoutEffect(() => {
		const update = (): void => {
			const menu = menuRef.current;
			if (menu === null) return;
			const rect = menu.getBoundingClientRect();
			const frame = fixedContainingFrame(menu);
			setPosition(
				placeAnchoredMenu(
					anchorInFrame(anchor, frame),
					{ width: rect.width || width, height: rect.height },
					{ width: frame.width, height: frame.height },
				),
			);
		};
		update();
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, [anchor, width]);

	useEffect(() => {
		const unregister = registerBackCloser(() => closeRef.current());
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			closeRef.current();
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
			unregister();
		};
	}, []);

	return (
		<>
			<div className="mscr-scrim" onClick={onClose} data-testid="menu-scrim" />
			<div
				ref={menuRef}
				className={`mcontext${position?.placement === "above" ? " above" : ""}`}
				role="menu"
				aria-label={label}
				data-testid={testId ?? "anchored-menu"}
				style={{
					width,
					left: position?.left ?? 0,
					top: position?.top ?? 0,
					visibility: position === null ? "hidden" : "visible",
				}}
			>
				{children}
			</div>
		</>
	);
}
