import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PendingSecretBadge, PendingSecrets } from "../components/PendingSecrets";
import { SecretCard } from "../components/SecretCard";
import { parseWorkspaceState } from "../gatewayData";
import {
	answeredFrom,
	applySecretEvent,
	hydratePendingSecrets,
	mergeAnsweredSecrets,
	parseAnsweredSecrets,
	parsePendingSecrets,
} from "../pendingSecrets";
import { wireFixtures } from "../storybook/fixtures";
import type { WireSecretEvent } from "../wire";

function request(requestId: string, extra: Partial<WireSecretEvent> = {}): WireSecretEvent {
	return {
		kind: "request",
		requestId,
		conversationId: "7",
		queued: true,
		...extra,
	};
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

	it("leaves a removal as Removed or Kept", () => {
		const removal = request("a", { action: "remove", toolCallId: "call-a", name: "TOKEN" });
		expect(answeredFrom(removal, "saved")[0]?.outcome).toBe("removed");
		expect(answeredFrom(removal, "cancelled")[0]?.outcome).toBe("kept");
	});
});

describe("the removal card", () => {
	const removal = (extra: Partial<WireSecretEvent> = {}) =>
		request("a", { action: "remove", name: "TOKEN", scope: "workspace", ...extra });

	it("removes only on Remove and keeps on Keep", async () => {
		const onAnswer = vi.fn(async () => undefined);
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={removal({ restartKind: "worker-sandbox" })}
				onAnswer={onAnswer}
				onCancel={onCancel}
			/>,
		);
		expect(screen.queryByTestId("secret-request-value")).toBeNull();
		expect(screen.getByText("worker and sandbox will restart")).toBeInTheDocument();
		expect(screen.getByText("Commands will lose access to this secret.")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Keep" }));
		await waitFor(() => expect(onCancel).toHaveBeenCalledWith("a"));
		expect(onAnswer).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled());
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(onAnswer).toHaveBeenCalledWith("a", { action: "remove" }));
	});

	it("says the global value applies again instead of losing access", () => {
		render(
			<SecretCard
				request={removal({ revealsGlobal: true })}
				onAnswer={nothing}
				onCancel={nothing}
			/>,
		);
		expect(screen.getByText(/the global value will apply here again/)).toBeInTheDocument();
		expect(screen.queryByText("Commands will lose access to this secret.")).toBeNull();
	});

	it("lets only the admin remove a global secret", () => {
		render(
			<SecretCard
				request={removal({ scope: "global" })}
				admin={false}
				onAnswer={nothing}
				onCancel={nothing}
			/>,
		);
		expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
	});
});

describe("the card for queued requests", () => {
	it("offers the global scope to the admin only", () => {
		const { rerender } = render(
			<SecretCard request={request("a")} onAnswer={nothing} onCancel={nothing} />,
		);
		expect(screen.getByRole("button", { name: "Every workspace" })).toBeInTheDocument();
		rerender(
			<SecretCard
				request={request("a")}
				admin={false}
				onAnswer={nothing}
				onCancel={nothing}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Every workspace" })).toBeNull();
		expect(screen.getByText("This workspace")).toBeInTheDocument();
	});
});

describe("the one-time card", () => {
	it("has no scope to choose and sends the value once", async () => {
		const onAnswer = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={request("a", {
					name: "OTP",
					description: "a code",
					hosts: ["example.com"],
					oneTime: true,
				})}
				onAnswer={onAnswer}
				onCancel={nothing}
			/>,
		);
		expect(screen.getByText("one-time")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "This workspace" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "123" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Use once" }));
		await waitFor(() =>
			expect(onAnswer).toHaveBeenCalledWith("a", expect.objectContaining({ value: "123" })),
		);
	});
});

describe("answered requests", () => {
	it("reads State.answeredSecrets and skips malformed records", () => {
		const state = parseWorkspaceState(wireFixtures.state, "home");
		expect(state.answeredSecrets.map((item) => [item.name, item.outcome])).toEqual([
			["NPM_TOKEN", "saved"],
			["OTP_CODE", "used"],
		]);
		expect(parseAnsweredSecrets([null, { requestId: "a", outcome: "saved" }])).toEqual([]);
	});

	it("records an outcome only for a request that had a card and a tool call", () => {
		const asked = request("a", { name: "TOKEN", toolCallId: "c1" });
		expect(answeredFrom(asked, "cancelled")).toEqual([
			{
				requestId: "a",
				conversationId: "7",
				toolCallId: "c1",
				name: "TOKEN",
				outcome: "cancelled",
			},
		]);
		expect(answeredFrom(undefined, "saved")).toEqual([]);
		expect(answeredFrom({ ...asked, toolCallId: undefined }, "saved")).toEqual([]);
		const once = mergeAnsweredSecrets([], answeredFrom(asked, "saved"));
		expect(mergeAnsweredSecrets(once, answeredFrom(asked, "saved"))).toEqual(once);
	});

	it("moves a one-time value from active to how it ended, never back", () => {
		const asked = request("a", {
			name: "OTP",
			toolCallId: "c1",
			oneTime: true,
		});
		const active = answeredFrom(asked, "saved");
		expect(active[0]).toMatchObject({ oneTime: true, outcome: "active" });
		const used = mergeAnsweredSecrets(active, [{ ...active[0]!, outcome: "used" }]);
		expect(used.map((item) => item.outcome)).toEqual(["used"]);
		expect(mergeAnsweredSecrets(used, active)).toEqual(used);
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
		expect(onSelect).toHaveBeenCalledWith("8", "b");
		expect(screen.queryByTestId("pending-secret-a")).toBeNull();
	});

	it("counts a conversation's requests", () => {
		render(<PendingSecretBadge pending={pending} conversationId="7" />);
		expect(screen.getByRole("img", { name: "Needs a secret: 1" })).toHaveTextContent("1");
	});
});
