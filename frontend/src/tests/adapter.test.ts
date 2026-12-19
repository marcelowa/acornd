import { describe, expect, it } from "vitest";
import fixture from "../../../desktop/testdata/view.json";
import { toTranscript, type WireView } from "../wire";

describe("toTranscript", () => {
	const entries = toTranscript(fixture as unknown as WireView);

	it("maps user, assistant, tool, notice and live entries in order", () => {
		expect(entries.map((entry) => entry.kind)).toEqual([
			"user",
			"assistant",
			"user",
			"assistant",
			"tool",
			"tool",
		]);
	});

	it("splits an assistant message into thinking and text blocks", () => {
		const second = entries[1];
		expect(second?.kind).toBe("assistant");
		if (second?.kind !== "assistant") return;
		expect(second.blocks.map((block) => block.kind)).toEqual(["thinking", "text"]);
		expect(second.blocks[1]?.kind === "text" ? second.blocks[1].text : "").toContain(
			"each client keeps its own cursor",
		);
	});

	it("joins a tool result with the call arguments from the assistant entry", () => {
		const tool = entries[4];
		expect(tool?.kind).toBe("tool");
		if (tool?.kind !== "tool") return;
		expect(tool.block.name).toBe("rg");
		expect(tool.block.args).toBe('-n "updateHub|coalesce" gateway/internal/control');
		expect(tool.block.status).toBe("done");
		expect(tool.block.output).toContain("hub.go:96");
	});

	it("marks a live tool slot as running", () => {
		const live = entries[5];
		expect(live?.kind).toBe("tool");
		if (live?.kind !== "tool") return;
		expect(live.block.name).toBe("go test");
		expect(live.block.status).toBe("running");
	});

	it("shows no author in a personal room", () => {
		const user = entries[0];
		expect(user?.kind === "user" ? user.author : "x").toBeUndefined();
	});
});
