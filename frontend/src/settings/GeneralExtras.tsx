import { useEffect, useState } from "react";
import { desktopBridge } from "../bridge";
import type { RemoteStatus } from "../bridge";
import type { ThemeChoice } from "../preferences";
import type { SetupInput, SetupPane } from "./setupData";
import type { ProviderSettings } from "../useProviderSettings";
import { SessionSection } from "./SessionSection";
import { SetupChecklist } from "./SetupChecklist";
import { ThemeSection } from "./ThemeSection";

export function useSetupFacts(
	settings: ProviderSettings,
	admin: boolean,
	gatewayId: string | undefined,
): SetupInput {
	const [remote, setRemote] = useState<RemoteStatus | undefined>(undefined);
	const [memberCount, setMemberCount] = useState<number | undefined>(undefined);

	useEffect(() => {
		let alive = true;
		setRemote(undefined);
		setMemberCount(undefined);
		void desktopBridge()
			.remoteStatus()
			.then(
				(next) => {
					if (alive) setRemote(next);
				},
				() => undefined,
			);
		if (admin) {
			void desktopBridge()
				.listPeople()
				.then(
					(next) => {
						if (alive) setMemberCount(next.people.length);
					},
					() => undefined,
				);
		}
		return () => {
			alive = false;
		};
	}, [admin, gatewayId]);

	const model = settings.defaultsState?.defaultModel ?? settings.state?.defaultModel;
	return {
		hasProvider: settings.providers.some((provider) => provider.authenticated),
		hasModel: model !== undefined,
		remoteConfigured: remote?.configured === true,
		remoteRestartRequired: remote?.restartRequired === true,
		memberCount: admin ? memberCount : undefined,
	};
}

export function GeneralExtras({
	settings,
	admin,
	gatewayId,
	onOpenPane,
	themeChoice,
	onThemeChange,
}: {
	settings: ProviderSettings;
	admin: boolean;
	gatewayId: string | undefined;
	onOpenPane: (pane: SetupPane) => void;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
}) {
	const setup = useSetupFacts(settings, admin, gatewayId);
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 16,
				marginTop: 4,
				marginBottom: 16,
			}}
		>
			<SetupChecklist input={setup} onOpen={onOpenPane} />
			<ThemeSection themeChoice={themeChoice} onThemeChange={onThemeChange} />
			<SessionSection />
		</div>
	);
}
