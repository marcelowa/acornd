import { useEffect, useRef, type ReactNode } from "react";
import { registerBackCloser } from "../backStack";

export function BottomSheet({
	testId,
	title,
	hint,
	onClose,
	children,
	footer,
	tall = false,
	full = false,
}: {
	testId?: string | undefined;
	title: string;
	hint?: string | undefined;
	onClose: () => void;
	children: ReactNode;
	footer?: ReactNode | undefined;
	tall?: boolean | undefined;
	full?: boolean | undefined;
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
				className={`msheet${tall ? " tall" : ""}${full ? " full" : ""}`}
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
