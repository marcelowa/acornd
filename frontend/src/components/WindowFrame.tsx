import type { ReactNode } from "react";
import { activeGateway, useGatewayStore } from "../gateways";

export function WindowFrame({
	title,
	children,
	scoped = true,
}: {
	title: string;
	children: ReactNode;
	scoped?: boolean;
}) {
	const store = useGatewayStore();
	const gateway = activeGateway(store);
	const label = scoped && gateway !== undefined ? `${title} — ${gateway.name}` : title;
	return (
		<div className="app">
			<div className="titlebar" data-tauri-drag-region>
				<div className="lights" aria-hidden="true">
					<i className="r" /> <i className="y" /> <i className="g" />
				</div>
				<div className="title" data-tauri-drag-region>
					{label}
				</div>
			</div>
			{children}
		</div>
	);
}
