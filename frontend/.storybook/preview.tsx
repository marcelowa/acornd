import type { Decorator, Preview } from "@storybook/react-vite";
import { loadFonts } from "../src/fonts";
import {
	installConsoleStory,
	normalizeStoryGlobals,
	type ConsoleFrame,
} from "../src/storybook/consoleStory";
import "../src/styles/tailwind.css";
import "../src/styles/tokens.css";
import "../src/styles/app.css";
import "./storybook.css";

/**
 * The three layout/input/host axes are independent. The toolbar writes one global per axis, and
 * this decorator maps them to the bridge's capability records and fake data. A state story owns
 * its data; modes never become separate stories.
 */
export const globalTypes = {
	layout: {
		name: "Layout",
		description: "Layout mode: wide shell or compact shell",
		toolbar: {
			icon: "sidebar",
			dynamicTitle: true,
			items: [
				{ value: "wide", title: "Wide", icon: "sidebar" },
				{ value: "compact", title: "Compact", icon: "sidebaralt" },
			],
		},
	},
	input: {
		name: "Input",
		description: "Input capability: touch, hover and pointer precision",
		toolbar: {
			icon: "pointerdefault",
			dynamicTitle: true,
			items: [
				{ value: "mouse", title: "Mouse / keyboard", icon: "pointerdefault" },
				{ value: "touch", title: "Touch", icon: "pointerhand" },
				{ value: "hybrid", title: "Touch + mouse", icon: "controls" },
			],
		},
	},
	host: {
		name: "Host",
		description: "Host capability: desktop, mobile or web",
		toolbar: {
			icon: "browser",
			dynamicTitle: true,
			items: [
				{ value: "desktop", title: "Desktop host", icon: "browser" },
				{ value: "mobile", title: "Mobile host", icon: "mobile" },
				{ value: "web", title: "Web host", icon: "globe" },
			],
		},
	},
	theme: {
		name: "Theme",
		description: "Light or dark tokens",
		toolbar: {
			icon: "moon",
			dynamicTitle: true,
			items: [
				{ value: "dark", title: "Dark", icon: "moon" },
				{ value: "light", title: "Light", icon: "sun" },
			],
		},
	},
};

let lastSignature = "";

const withProductAxes: Decorator = (Story, context) => {
	const globals = normalizeStoryGlobals(context.globals);
	const rawFrame = context.parameters.consoleFrame;
	const frame: ConsoleFrame =
		rawFrame === "empty" ||
		rawFrame === "opening" ||
		rawFrame === "offline" ||
		rawFrame === "hidden"
			? rawFrame
			: "default";
	const signature = [
		context.id,
		globals.layout,
		globals.input,
		globals.host,
		globals.theme,
		frame,
	].join("|");
	if (signature !== lastSignature) {
		lastSignature = signature;
		installConsoleStory({ globals, frame });
	}
	document.documentElement.dataset.theme = globals.theme;
	const compact = globals.layout === "compact";
	return (
		<div
			key={signature}
			className={`storybook-console-root${compact ? " storybook-console-root--compact" : ""}`}
		>
			{compact ? (
				<div className="storybook-phone-frame" data-testid="storybook-phone-frame">
					<div className="storybook-phone-screen">
						<Story />
					</div>
				</div>
			) : (
				<Story />
			)}
		</div>
	);
};

const preview: Preview = {
	decorators: [withProductAxes],
	initialGlobals: {
		layout: "wide",
		input: "mouse",
		host: "desktop",
		theme: "dark",
	},
	parameters: {
		layout: "fullscreen",
		options: {
			storySort: {
				order: ["Changes", "Screens"],
			},
		},
	},
	beforeAll: async () => {
		await loadFonts();
	},
};

export default preview;
