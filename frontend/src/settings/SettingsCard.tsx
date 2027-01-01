import type { HTMLAttributes, ReactNode } from "react";

/** One column in a narrow pane and several in a wide one, so no list ever scrolls sideways. */
export function SettingsCards({ testId, children }: { testId: string; children: ReactNode }) {
	return (
		<div className="set-cards" data-testid={testId}>
			{children}
		</div>
	);
}

export function SettingsCard({
	title,
	tags,
	facts,
	actions,
	children,
	...rest
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
	title: ReactNode;
	tags?: ReactNode;
	facts: [label: string, value: ReactNode][];
	actions: ReactNode;
}) {
	return (
		<article {...rest} className="card set-card">
			<div className="set-card-head">
				<div className="set-card-title">{title}</div>
				{tags}
			</div>
			{children}
			<dl className="set-card-facts">
				{facts.map(([label, value]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			<div className="set-card-actions">{actions}</div>
		</article>
	);
}
