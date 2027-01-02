import { useEffect, useRef, type ReactNode } from "react";
import { registerBackCloser } from "../backStack";
import { stepUpSnapshot } from "../stepUp";

/** A settings dialog with a title and a close button; Escape and Back close it. */
export function FormDialog({
	title,
	testId,
	busy,
	onClose,
	children,
}: {
	title: string;
	testId: string;
	busy: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	const dialog = useRef<HTMLDivElement>(null);
	const close = useRef(onClose);
	close.current = busy ? () => undefined : onClose;

	useEffect(() => {
		dialog.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
		const onKey = (event: KeyboardEvent): void => {
			// A step-up dialog opened by the save sits on top and takes Escape first.
			if (event.key !== "Escape" || stepUpSnapshot().open) return;
			event.preventDefault();
			event.stopPropagation();
			close.current();
		};
		window.addEventListener("keydown", onKey, true);
		const unregister = registerBackCloser(() => close.current());
		return () => {
			window.removeEventListener("keydown", onKey, true);
			unregister();
		};
	}, []);

	return (
		<>
			<div className="scrim pdlg-scrim" onClick={() => close.current()} />
			<div
				ref={dialog}
				className="pdlg set-form-dlg"
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-testid={testId}
			>
				<div className="pdlg-head">
					<span>{title}</span>
					<button
						type="button"
						className="hact"
						style={{ marginLeft: "auto" }}
						onClick={() => close.current()}
						aria-label="Close"
					>
						×
					</button>
				</div>
				{children}
			</div>
		</>
	);
}
