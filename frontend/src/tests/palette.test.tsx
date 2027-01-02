import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CommandRegistry } from "../commands";
import { Palette } from "../palette/Palette";

const commands = { paletteIds: () => [], run: vi.fn() } as unknown as CommandRegistry;

function open(onSelectWorkspace: (name: string) => void, onClose = () => {}) {
	render(
		<Palette
			commands={commands}
			sessions={[{ id: "8", title: "Second", tone: "idle", age: "2m", cost: "$0.00" }]}
			workspaceTitle="Home"
			workspaces={[
				{ name: "home", title: "Home", meta: "home · personal · ready", current: true },
				{ name: "site", title: "Site", meta: "site · room · stopped", current: false },
			]}
			onSelectWorkspace={onSelectWorkspace}
			showShortcutHints={false}
			onClose={onClose}
		/>,
	);
}

describe("Palette", () => {
	it("names the open workspace on a session and marks it in the list", () => {
		open(() => {});
		expect(screen.getByTestId("palette-item-session-8")).toHaveTextContent("Home · 2m");
		expect(screen.getByTestId("palette-item-ws-home")).toHaveTextContent("ready ✓");
		expect(screen.getByTestId("palette-item-ws-site")).not.toHaveTextContent("✓");
	});

	it("switches workspace by click", () => {
		const select = vi.fn();
		const close = vi.fn();
		open(select, close);
		fireEvent.click(screen.getByTestId("palette-item-ws-site"));
		expect(select).toHaveBeenCalledWith("site");
		expect(close).toHaveBeenCalled();
	});

	it("switches workspace with the keyboard", () => {
		const select = vi.fn();
		open(select);
		const input = screen.getByTestId("palette-input");
		fireEvent.change(input, { target: { value: "site" } });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(select).toHaveBeenCalledWith("site");
	});
});
