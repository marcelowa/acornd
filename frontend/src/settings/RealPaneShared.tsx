import { Button, Dot } from "../components/primitives";

export function PaneLoading({ testId, label = "Loading…" }: { testId: string; label?: string }) {
	return (
		<div className="pane-skeleton" data-testid={testId} role="status" aria-label={label}>
			<div className="pane-skeleton-line" />
			<div className="pane-skeleton-line" />
			<div className="pane-skeleton-line short" />
		</div>
	);
}

export function PaneErrorStrip({
	testId,
	message,
	retryTestId,
	onRetry,
	dismissTestId,
	onDismiss,
}: {
	testId: string;
	message: string;
	retryTestId?: string;
	onRetry?: () => void;
	dismissTestId?: string;
	onDismiss?: () => void;
}) {
	return (
		<div className="gw-strip err" role="alert" data-testid={testId}>
			<Dot tone="err" />
			<span>{message}</span>
			<span className="spacer" />
			{onRetry !== undefined && retryTestId !== undefined ? (
				<Button className="btn-sm" onClick={onRetry} data-testid={retryTestId}>
					Retry
				</Button>
			) : null}
			{onDismiss !== undefined && dismissTestId !== undefined ? (
				<Button className="btn-sm" onClick={onDismiss} data-testid={dismissTestId}>
					Dismiss
				</Button>
			) : null}
		</div>
	);
}
