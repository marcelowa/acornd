import { useSettingsResource, type SettingsResource } from "./settingsCache";

export type PaneResource<T> = SettingsResource<T>;

/** Load one settings resource through the shared cache keyed by gateway and pane. */
export function usePaneResource<T>(key: string, load: () => Promise<T>): PaneResource<T> {
	return useSettingsResource(key, load);
}
