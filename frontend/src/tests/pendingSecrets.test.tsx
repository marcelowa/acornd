import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PendingSecretBadge, PendingSecrets } from "../components/PendingSecrets";
import { SecretRequestDialog, SecretRequestQueue } from "../components/SecretRequestDialog";
import { parseWorkspaceState } from "../gatewayData";
import {
	answerableSecret,
	applySecretEvent,
	hydratePendingSecrets,
	parsePendingSecrets,
} from "../pendingSecrets";
import { wireFixtures } from "../storybook/fixtures";
import type { WireSecretEvent } from "../wire";

function request(requestId: string, extra: Partial<WireSecretEvent> = {}): WireSecretEvent {
	return { kind: "request", requestId, conversationId: "7", queued: true, ...extra };
}

const nothing = async (): Promise<void> => undefined;

describe("pending secret data", () => {
	it("reads State.pending from the wire fixture as request events", () => {
		const state = parseWorkspaceState(wireFixtures.state, "home");
		expect(state.pending.map((item) => [item.kind, item.name, item.oneTime ?? false])).toEqual([
			["request", "GITHUB_TOKEN", false],
			["request", "ONE_TIME_CODE", true],
		]);
		expect(state.pending[0]).not.toHaveProperty("value");
		expect(parsePendingSecrets(undefined)).toEqual([]);
		expect(parsePendingSecrets([null, { name: "NO_ID" }])).toEqual([]);
	});

	it("treats a snapshot as the whole queued set and keeps known requests in place", () => {
		const current = [request("b"), request("gone"), request("live", { queued: false })];
		const next = hydratePendingSecrets(current, [
			request("a"),
			request("b", { description: "newer" }),
		]);
		expect(next.map((item) => item.requestId)).toEqual(["b", "live", "a"]);
		expect(next[0]?.description).toBe("newer");
	});

	it("adds, replaces and removes by request id", () => {
		const added = applySecretEvent([request("a")], request("b"));
		expect(added.map((item) => item.requestId)).toEqual(["a", "b"]);
		const replaced = applySecretEvent(added, request("a", { name: "TOKEN" }));
		expect(replaced[0]?.name).toBe("TOKEN");
		expect(replaced).toHaveLength(2);
		for (const kind of ["resolved", "cancelled", "used"] as const) {
			expect(applySecretEvent(added, { kind, requestId: "a" })).toEqual([request("b")]);
		}
	});

	it("never offers the stored-secret card for a one-time or remove request", () => {
		expect(answerableSecret(request("a"))).toBe(true);
		expect(answerableSecret(request("a", { oneTime: true }))).toBe(false);
		expect(answerableSecret(request("a", { action: "remove" }))).toBe(false);
	});
});

describe("the card for queued requests", () => {
	it("tags a queued request and offers the global scope to the admin only", () => {
		const { rerender } = render(
			<SecretRequestDialog request={request("a")} onAnswer={nothing} onCancel={nothing} />,
		);
		expect(screen.getByText("queued")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Every workspace" })).toBeInTheDocument();
		rerender(
			<SecretRequestDialog
				request={request("a")}
				admin={false}
				onAnswer={nothing}
				onCancel={nothing}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Every workspace" })).toBeNull();
		expect(screen.getByRole("button", { name: "This workspace" })).toBeInTheDocument();
	});

	it("steps through several requests and stays put when another arrives first", async () => {
		const onCancel = vi.fn(nothing);
		const card = (requests: WireSecretEvent[]) => (
			<SecretRequestQueue requests={requests} onAnswer={nothing} onCancel={onCancel} />
		);
		const first = request("a", { name: "FIRST" });
		const second = request("b", { name: "SECOND" });
		const { rerender } = render(card([first, second]));
		expect(screen.getByText("1 of 2")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Next" }));
		expect(screen.getByRole("dialog", { name: "Set SECOND" })).toBeInTheDocument();
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "typed" },
		});
		rerender(card([request("c", { name: "THIRD" }), first, second]));
		expect(screen.getByRole("dialog", { name: "Set SECOND" })).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-value")).toHaveValue("typed");
		fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
		await waitFor(() => expect(onCancel).toHaveBeenCalledWith("b"));
		rerender(card([first]));
		expect(screen.getByRole("dialog", { name: "Set FIRST" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
	});
});

describe("the pending list and badge", () => {
	const pending = [
		request("a", { name: "TOKEN" }),
		request("b", { conversationId: "8", name: "CODE", oneTime: true }),
	];
	const conversations = [
		{ id: "7", title: "Refactor the SSE hub" },
		{ id: "8", title: "Budget page" },
	];

	it("shows nothing while nothing waits", () => {
		const { container } = render(
			<>
				<PendingSecrets pending={[]} conversations={conversations} onSelect={vi.fn()} />
				<PendingSecretBadge pending={pending} conversationId="9" />
			</>,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it.each([false, true])("lists every request and opens its session (compact %s)", (compact) => {
		const onSelect = vi.fn();
		render(
			<PendingSecrets
				pending={pending}
				conversations={conversations}
				compact={compact}
				onSelect={onSelect}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Needs a secret 2" }));
		expect(screen.getByTestId("pending-secret-a")).toHaveTextContent(
			"queuedRefactor the SSE hub · TOKEN",
		);
		expect(screen.getByTestId("pending-secret-b")).toHaveTextContent(
			"one-timeBudget page · CODE",
		);
		fireEvent.click(screen.getByTestId("pending-secret-b"));
		expect(onSelect).toHaveBeenCalledWith("8");
		expect(screen.queryByTestId("pending-secret-a")).toBeNull();
	});

	it("counts a conversation's requests", () => {
		render(<PendingSecretBadge pending={pending} conversationId="7" />);
		expect(screen.getByRole("img", { name: "Needs a secret: 1" })).toHaveTextContent("1");
	});
});
