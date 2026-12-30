import { useCallback, useState } from "react";
import type { SavedGateways } from "../mobileGateway";
import { MobileGatewaySetup } from "../views/MobileGatewaySetup";
import { MobileGateways } from "../views/MobileGateways";

declare global {
	interface Window {
		__ACORND_STORY_NAVIGATION__?: string[];
		__ACORND_STORY_LEAVE__?: number;
	}
}

export function mobileStoryNavigation(): string[] {
	return window.__ACORND_STORY_NAVIGATION__ ?? [];
}

/** Real MobileGatewaySetup with navigation captured so a story never reloads the Storybook iframe. */
export function MobileGatewaySetupStory({
	navigate,
}: {
	navigate?: ((url: string) => void) | undefined;
} = {}) {
	const onNavigate = useCallback(
		(url: string) => {
			window.__ACORND_STORY_NAVIGATION__ = [
				...(window.__ACORND_STORY_NAVIGATION__ ?? []),
				url,
			];
			navigate?.(url);
		},
		[navigate],
	);
	return <MobileGatewaySetup navigate={onNavigate} />;
}

/** Real saved-gateway list with its own state, mounted directly for the native mobile stories. */
export function MobileGatewaysStory({
	saved,
	onSaved,
	onLeave,
}: {
	saved: SavedGateways;
	onSaved?: ((next: SavedGateways) => void) | undefined;
	onLeave?: (() => void) | undefined;
}) {
	const [current, setCurrent] = useState(saved);
	const leave = useCallback(() => {
		window.__ACORND_STORY_LEAVE__ = (window.__ACORND_STORY_LEAVE__ ?? 0) + 1;
		onLeave?.();
	}, [onLeave]);
	return (
		<MobileGateways
			saved={current}
			onSaved={(next) => {
				setCurrent(next);
				onSaved?.(next);
			}}
			onLeave={leave}
		/>
	);
}
