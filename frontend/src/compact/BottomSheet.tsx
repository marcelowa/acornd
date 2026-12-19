import { useEffect, useRef, type ReactNode } from "react";
import { registerBackCloser } from "../backStack";

export function ScanSearchIcon() {
	return (
		<svg
			className="mscan-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M3 7V5a2 2 0 0 1 2-2h2" />
			<path d="M17 3h2a2 2 0 0 1 2 2v2" />
			<path d="M21 17v2a2 2 0 0 1-2 2h-2" />
			<path d="M7 21H5a2 2 0 0 1-2-2v-2" />
			<circle cx="12" cy="12" r="3" />
			<path d="m16 16-1.9-1.9" />
		</svg>
	);
}

export function BottomSheet({
	testId,
	title,
	hint,
	onClose,
	children,
	footer,
	tall = false,
}: {
	testId?: string | undefined;
	title: string;
	hint?: string | undefined;
	onClose: () => void;
	children: ReactNode;
	footer?: ReactNode | undefined;
	tall?: boolean | undefined;
}) {
	const closeRef = useRef(onClose);
	closeRef.current = onClose;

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
			<div className="msheet-scrim" onClick={onClose} data-testid="sheet-scrim" />
			<div
				className={`msheet${tall ? " tall" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-testid={testId ?? "compact-sheet"}
			>
				<div className="mgrabber" />
				<div className="msheet-h">
					<span className="msheet-title">{title}</span>
					{hint !== undefined && hint !== "" ? (
						<span className="hint">{hint}</span>
					) : null}
					<button
						type="button"
						className="micon small"
						aria-label="Close"
						onClick={onClose}
					>
						×
					</button>
				</div>
				<div className="msheet-body">{children}</div>
				{footer !== undefined ? <div className="msheet-footer">{footer}</div> : null}
			</div>
		</>
	);
}
