import type { ReactNode } from "react";

export function ScreenHeader({
	title,
	subtitle,
	onBack,
	right,
}: {
	title: string;
	subtitle?: string | undefined;
	onBack: () => void;
	right?: ReactNode | undefined;
}) {
	return (
		<header className="mscreen-head">
			<button type="button" className="mback" aria-label="Back" onClick={onBack}>
				‹
			</button>
			<div className="mtitle-wrap">
				<div className="mtitle">{title}</div>
				{subtitle !== undefined && subtitle !== "" ? (
					<div className="msub">{subtitle}</div>
				) : null}
			</div>
			{right !== undefined ? <div className="mright">{right}</div> : null}
		</header>
	);
}
