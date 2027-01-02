import type { Decorator } from "@storybook/react-vite";
import { UiMocksContext, type UiMocks } from "../../../uiMocks";
import "./mocks.css";

/** The session list changes (1.1, 1.2) show on every mock, so no screen contradicts another. */
export function withMocks(mocks: UiMocks): Decorator[] {
	return [
		(Story) => (
			<UiMocksContext.Provider value={{ hideCost: true, archive: true, ...mocks }}>
				<Story />
			</UiMocksContext.Provider>
		),
	];
}
