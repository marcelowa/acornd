import type { ConsoleController } from "../consoleController";
import type { AnchorRect } from "../lib/anchor";
import { AnchoredMenu } from "./AnchoredMenu";

export function SessionMenuSheet({
	controller,
	conversationId,
	anchor,
	onClose,
	onSecrets,
	onGateways,
}: {
	controller: ConsoleController;
	conversationId: string | undefined;
	anchor: AnchorRect;
	onClose: () => void;
	onSecrets?: (() => void) | undefined;
	onGateways?: (() => void) | undefined;
}) {
	const { realMode, real, commands, allSessions, selectedId } = controller;
	const realConversation =
		realMode && conversationId !== undefined
			? real.conversations.find((item) => item.id === conversationId)
			: undefined;
	const previewConversation = !realMode
		? allSessions.find((item) => item.id === conversationId)
		: undefined;
	const title = realConversation?.title ?? previewConversation?.title ?? "Session";
	const running = realMode
		? realConversation?.running === true
		: previewConversation?.tone === "run";
	const id = conversationId ?? (realMode ? real.selectedConversationId : selectedId);
	if (id === undefined || id === "") return null;
	const runAndClose = (
		command: Parameters<typeof commands.run>[0],
		invocation?: Parameters<typeof commands.run>[1],
	): void => {
		onClose();
		void commands.run(command, invocation);
	};
	return (
		<AnchoredMenu
			anchor={anchor}
			label="Session actions"
			testId="session-menu-sheet"
			onClose={onClose}
		>
			<div className="mcontext-head">{title}</div>
			<button
				type="button"
				className="mcontext-row"
				role="menuitem"
				disabled={!commands.available("session.rename", { conversationId: id })}
				onClick={() => runAndClose("session.rename", { conversationId: id })}
			>
				<span>Rename</span>
			</button>
			<button
				type="button"
				className="mcontext-row"
				role="menuitem"
				disabled={!commands.available("session.compact", { conversationId: id })}
				onClick={() => runAndClose("session.compact", { conversationId: id })}
			>
				<span>Compact…</span>
			</button>
			<button
				type="button"
				className="mcontext-row"
				role="menuitem"
				onClick={() => {
					onClose();
					onSecrets?.();
				}}
				data-testid="session-menu-secrets"
			>
				<span>Secrets</span>
			</button>
			{onGateways === undefined ? null : (
				<button
					type="button"
					className="mcontext-row"
					role="menuitem"
					onClick={() => {
						onClose();
						onGateways();
					}}
					data-testid="session-menu-gateways"
				>
					<span>Gateways…</span>
				</button>
			)}
			<button
				type="button"
				className="mcontext-row"
				role="menuitem"
				disabled={!commands.available("session.hide", { conversationId: id, hidden: true })}
				onClick={() => runAndClose("session.hide", { conversationId: id, hidden: true })}
			>
				<span>Hide</span>
			</button>
			{running ? (
				<>
					<div className="mcontext-sep" />
					<button
						type="button"
						className="mcontext-row danger"
						role="menuitem"
						disabled={!commands.available("session.stop", { conversationId: id })}
						onClick={() => runAndClose("session.stop", { conversationId: id })}
					>
						<span className="dot run" />
						<span>Stop run</span>
					</button>
				</>
			) : null}
		</AnchoredMenu>
	);
}
