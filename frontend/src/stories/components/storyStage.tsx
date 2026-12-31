import type { ReactNode } from "react";

export function Stage({ children }: { children: ReactNode }) {
	return (
		<div className="app">
			<div className="pane-b">{children}</div>
		</div>
	);
}

export function CompactStage({ children }: { children: ReactNode }) {
	return <div className="compact">{children}</div>;
}
