import type { InspectorData, InspectorRow } from "./inspectorData";

function Section({ title, rows, testId }: { title: string; rows: InspectorRow[]; testId: string }) {
	if (rows.length === 0) return null;
	return (
		<div className="sec" data-testid={testId}>
			<div className="sec-h">{title}</div>
			{rows.map((row) => (
				<div className="kv" key={row.label}>
					<span className="k">{row.label}</span>
					<span className={`v${row.strong === true ? " strong" : ""}`}>{row.value}</span>
				</div>
			))}
		</div>
	);
}

export function RealInspector({ data }: { data: InspectorData }) {
	return (
		<aside className="inspector" data-testid="inspector">
			<Section title="Run" rows={data.run} testId="inspector-run" />
			{data.usage.length > 0 ? (
				<div className="sec" data-testid="inspector-usage">
					<div className="sec-h">Usage</div>
					{data.usage.map((row) => (
						<div className="kv" key={row.label}>
							<span className="k">{row.label}</span>
							<span className={`v${row.strong === true ? " strong" : ""}`}>
								{row.value}
							</span>
						</div>
					))}
					{data.context !== undefined ? (
						<div className="bar" aria-hidden="true">
							<i style={{ width: `${data.context.percent}%` }} />
						</div>
					) : null}
				</div>
			) : null}
			<Section title="This session" rows={data.session} testId="inspector-session" />
		</aside>
	);
}
