import { useEffect, useRef, type ReactNode } from "react";
import type { Decorator, Preview } from "@storybook/react-vite";
import { loadFonts } from "../src/fonts";
import {
	cleanupInstallation,
	installStory,
	isStoryInstalled,
	normalizeStoryGlobals,
	type StoryInstallation,
	type StoryGlobals,
	type StorybookStoryOptions,
} from "../src/storybook/installStory";
import "../src/styles/tailwind.css";
import "../src/styles/tokens.css";
import "../src/styles/app.css";
import "./storybook.css";

/**
 * The three layout/input/host axes are independent. The toolbar writes one global per axis, and
 * this decorator maps them to the bridge's capability records and fake data. A state story owns
 * its fixture, route and storage under parameters.storybook; modes never become separate stories.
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

let activeSignature = "";
let activeInstallation: StoryInstallation | null = null;

function StoryFrame({
	installation,
	globals,
	children,
}: {
	installation: StoryInstallation;
	globals: StoryGlobals;
	children: ReactNode;
}) {
	const cancelCleanup = useRef<(() => void) | null>(null);
	useEffect(() => {
		cancelCleanup.current?.();
		cancelCleanup.current = null;
		return () => {
			// Defer one turn so React StrictMode's setup-cleanup-setup cycle does not drop the bridge.
			const timer = window.setTimeout(() => cleanupInstallation(installation), 0);
			cancelCleanup.current = () => window.clearTimeout(timer);
		};
	}, [installation]);
	const compact = globals.layout === "compact";
	return (
		<div
			className={`storybook-console-root${compact ? " storybook-console-root--compact" : ""}`}
		>
			{compact ? (
				<div className="storybook-phone-frame" data-testid="storybook-phone-frame">
					<div className="storybook-phone-screen">{children}</div>
				</div>
			) : (
				children
			)}
		</div>
	);
}

const withProductAxes: Decorator = (Story, context) => {
	const globals = normalizeStoryGlobals(context.globals);
	const options = (context.parameters as { storybook?: StorybookStoryOptions }).storybook ?? {};
	const signature = JSON.stringify([context.id, globals, options]);
	if (signature !== activeSignature || !isStoryInstalled(activeInstallation)) {
		activeSignature = signature;
		activeInstallation = installStory({ ...options, globals });
	}
	return (
		<StoryFrame key={signature} installation={activeInstallation} globals={globals}>
			<Story />
		</StoryFrame>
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
				order: ["Components", "Screens", "Features", "Changes"],
			},
		},
	},
	beforeAll: async () => {
		await loadFonts();
	},
};

export default preview;
