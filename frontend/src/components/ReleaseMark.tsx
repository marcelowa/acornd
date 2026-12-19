import { ArrowUp, RotateCw } from "lucide-react";
import type { UpdateStatus } from "../bridge";

export function ReleaseMark({
	status,
	onOpen,
}: {
	status: UpdateStatus | undefined;
	onOpen: () => void;
}) {
	if (status === undefined) return null;
	if (status.restartRequired === true) {
		return (
			<button
				type="button"
				className="theme-btn"
				aria-label="Restart pending: the new build is on disk"
				onClick={onOpen}
				data-testid="release-mark"
				data-state="restart"
			>
				<RotateCw aria-hidden="true" className="size-4" />
				<span>Restart</span>
			</button>
		);
	}
	if (status.available !== true) return null;
	return (
		<button
			type="button"
			className="theme-btn"
			aria-label={
				status.latest === undefined || status.latest === ""
					? "Update available"
					: `Update available: ${status.latest}`
			}
			onClick={onOpen}
			data-testid="release-mark"
			data-state="available"
		>
			<ArrowUp aria-hidden="true" className="size-4" />
			<span className="mono">{status.latest}</span>
		</button>
	);
}
