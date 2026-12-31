import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";
import {
	createFakeGatewayConfig,
	initFakeGateway,
	type FakeGatewayOptions,
} from "../storybook/fakeGateway";
import { onboardingFixture } from "../stories/screens/Onboarding/onboardingStoryData";

let disposeBridge: (() => void) | undefined;

function openRoute(path: string, options: FakeGatewayOptions = {}): { unmount: () => void } {
	disposeBridge?.();
	disposeBridge = initFakeGateway(createFakeGatewayConfig(onboardingFixture(options)));
	window.history.replaceState({}, "", path);
	return render(<App />);
}

afterEach(() => {
	disposeBridge?.();
	disposeBridge = undefined;
	window.history.replaceState({}, "", "/");
});

describe("onboarding deep links", () => {
	const steps = [
		{ step: "connect", heading: "Connect to an install" },
		{ step: "claim", heading: "Claim this install" },
		{ step: "remote", heading: "Remote access" },
		{ step: "provider", heading: "Connect a provider" },
		{ step: "models", heading: "Allow models" },
	] as const;

	it("opens each onboarding step from /setup/<step> in the wide shell", async () => {
		for (const item of steps) {
			const view = openRoute(`/setup/${item.step}`, { layout: "wide" });
			expect(screen.getByRole("heading", { name: item.heading })).toBeInTheDocument();
			expect(screen.queryByTestId("gateway-switcher")).not.toBeInTheDocument();
			view.unmount();
		}
	});

	it("opens a deep-linked step in the compact onboarding frame", () => {
		const view = openRoute("/setup/models", { layout: "compact" });
		expect(screen.getByTestId("compact-onboarding")).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Allow models" })).toBeInTheDocument();
		view.unmount();
	});

	it("falls back to Connect for an unknown step", () => {
		const view = openRoute("/setup/unknown", { layout: "wide" });
		expect(screen.getByRole("heading", { name: "Connect to an install" })).toBeInTheDocument();
		view.unmount();
	});

	it("updates the visible step when the route changes while mounted", async () => {
		const view = openRoute("/setup/connect", { layout: "wide" });
		expect(screen.getByRole("heading", { name: "Connect to an install" })).toBeInTheDocument();
		window.history.replaceState({}, "", "/setup/provider");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await waitFor(() =>
			expect(screen.getByRole("heading", { name: "Connect a provider" })).toBeInTheDocument(),
		);
		view.unmount();
	});

	it("keeps the step on the web host once the session gate admits the user", async () => {
		const view = openRoute("/setup/provider", {
			kind: "web",
			host: "web",
			layout: "wide",
			session: { setup: false, signedIn: true },
		});
		expect(
			await screen.findByRole("heading", { name: "Connect a provider" }),
		).toBeInTheDocument();
		view.unmount();
	});
});
