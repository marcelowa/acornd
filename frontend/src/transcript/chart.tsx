import { chartRefusal, parseChart } from "./chart-source";

export interface ChartProps {
	source: string;
}

export function Chart({ source }: ChartProps) {
	const points = parseChart(source);

	if (points === undefined) {
		return (
			<div className="chart-block" data-state="refused">
				<div className="code-block">
					<span className="code-lang">chart</span>
					<pre>
						<code>{source}</code>
					</pre>
				</div>
				<p className="chart-note">Chart not drawn: {chartRefusal(source)}</p>
			</div>
		);
	}

	const most = Math.max(...points.map((point) => point.value));

	return (
		<div className="chart-block">
			{points.map((point, index) => (
				<div className="chart-row" key={`${point.label}-${index}`}>
					<span className="chart-label" title={point.label}>
						{point.label}
					</span>
					<span className="chart-track">
						<span
							className="chart-bar"
							style={{
								inlineSize: most === 0 ? "0%" : `${(point.value / most) * 100}%`,
							}}
						/>
					</span>
					<span className="chart-value">{point.value}</span>
				</div>
			))}
		</div>
	);
}
