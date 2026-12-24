import type { ReactNode } from "react";
import { X } from "lucide-react";
import { activeGateway, useGatewayStore } from "../gateways";

export function WindowFrame({
	title,
	children,
	scoped = true,
	onClose,
	className = "",
}: {
	title: string;
	children: ReactNode;
	scoped?: boolean;
	onClose?: (() => void) | undefined;
	className?: string | undefined;
}) {
	const store = useGatewayStore();
	const gateway = activeGateway(store);
	const label = scoped && gateway !== undefined ? `${title} — ${gateway.name}` : title;
	return (
		<div className={["app", className].filter(Boolean).join(" ")}>
			<div className="titlebar" data-tauri-drag-region>
				<div className="lights" aria-hidden="true">
					<i className="r" /> <i className="y" /> <i className="g" />
				</div>
				<div className="title" data-tauri-drag-region>
					{label}
				</div>
				{onClose === undefined ? null : (
					<button
						type="button"
						className="icon-btn titlebar-close"
						aria-label="Close settings"
						title="Back"
						onClick={onClose}
						data-testid="settings-close"
					>
						<X aria-hidden="true" className="mscan-icon" strokeWidth={2} />
					</button>
				)}
			</div>
			{children}
		</div>
	);
}
