import { parseSpark, sparkRefusal } from "./spark-source";

export interface SparkProps {
	source: string;
}

export function Spark({ source }: SparkProps) {
	const values = parseSpark(source);

	if (values === undefined) {
		return (
			<div className="spark-block" data-state="refused">
				<div className="code-block">
					<span className="code-lang">spark</span>
					<pre>
						<code>{source}</code>
					</pre>
				</div>
				<p className="spark-note">Spark not drawn: {sparkRefusal(source)}</p>
			</div>
		);
	}

	const first = values.at(0) ?? 0;
	const last = values.at(-1) ?? first;
	const least = Math.min(...values);
	const most = Math.max(...values);
	const span = most - least;
	const height = 24;
	const points = values
		.map((value, index) => {
			const across = 1 + (index / (values.length - 1)) * 98;
			const down =
				span === 0 ? height / 2 : height - 1.5 - ((value - least) / span) * (height - 3);
			return `${across.toFixed(2)},${down.toFixed(2)}`;
		})
		.join(" ");

	return (
		<div className="spark-block">
			<span className="spark-end">{first}</span>
			<svg
				className="spark-line"
				viewBox={`0 0 100 ${height}`}
				preserveAspectRatio="none"
				aria-hidden="true"
			>
				<polyline
					points={points}
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					vectorEffect="non-scaling-stroke"
					strokeLinejoin="round"
					strokeLinecap="round"
				/>
			</svg>
			<span className="spark-end">{last}</span>
		</div>
	);
}
