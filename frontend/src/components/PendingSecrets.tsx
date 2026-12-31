import { useState } from "react";
import { BottomSheet } from "../compact/BottomSheet";
import type { WireSecretEvent } from "../wire";
import { Tag } from "./primitives";

const HEADING = "Needs a secret";

/** How many requests a conversation is waiting on, for its row in the session list. */
export function PendingSecretBadge({
	pending,
	conversationId,
}: {
	pending: readonly WireSecretEvent[];
	conversationId: string;
}) {
	const count = pending.filter((item) => item.conversationId === conversationId).length;
	if (count === 0) return null;
	const label = `${HEADING}: ${count}`;
	return (
		<span
			role="img"
			aria-label={label}
			title={label}
			data-testid={`secret-badge-${conversationId}`}
		>
			<Tag tone="warn">{count}</Tag>
		</span>
	);
}

function kindOf(item: WireSecretEvent): "remove" | "one-time" | "queued" {
	if (item.action === "remove") return "remove";
	return item.oneTime === true ? "one-time" : "queued";
}

/**
 * Every request waiting in the workspace, behind one control that only shows while there is one.
 * Choosing a row opens its conversation, where the card is. Compact lists them in a sheet.
 */
export function PendingSecrets({
	pending,
	conversations,
	compact = false,
	onSelect,
}: {
	pending: readonly WireSecretEvent[];
	conversations: readonly { id: string; title: string }[];
	compact?: boolean | undefined;
	onSelect: (conversationId: string, requestId: string) => void;
}) {
	const [open, setOpen] = useState(false);
	if (pending.length === 0) return null;
	const rows = (
		<div className="queued-rows pending-secret-rows">
			{pending.map((item) => (
				<button
					type="button"
					key={item.requestId}
					className="queued-row pending-secret-row"
					data-testid={`pending-secret-${item.requestId}`}
					onClick={() => {
						setOpen(false);
						if (item.conversationId !== undefined) {
							onSelect(item.conversationId, item.requestId);
						}
					}}
				>
					<Tag {...(item.action === "remove" ? { tone: "warn" as const } : {})}>
						{kindOf(item)}
					</Tag>
					<span className="qt">
						{conversations.find((entry) => entry.id === item.conversationId)?.title} ·{" "}
						<span className="mono">{item.name}</span>
					</span>
				</button>
			))}
		</div>
	);
	return (
		<>
			<button
				type="button"
				className={
					compact ? "mfilter pending-secret-toggle" : "hchip pending-secret-toggle"
				}
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				data-testid="pending-secrets-toggle"
			>
				{HEADING} <b>{pending.length}</b>
			</button>
			{!open ? null : compact ? (
				<BottomSheet
					title={HEADING}
					testId="pending-secret-sheet"
					onClose={() => setOpen(false)}
				>
					<div className="msheet-form">{rows}</div>
				</BottomSheet>
			) : (
				<div className="pending-secret-list" data-testid="pending-secret-list">
					{rows}
				</div>
			)}
		</>
	);
}
