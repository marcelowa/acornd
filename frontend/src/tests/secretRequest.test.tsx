import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SecretAnswerInput, SecretRemoveInput } from "../bridge";
import { SecretCard } from "../components/SecretCard";
import { SecretInput } from "../components/SecretInput";

const request = {
	kind: "request" as const,
	requestId: "s1",
	conversationId: "c1",
	name: "GITHUB_TOKEN",
	description: "A read-only token for the release script",
	hosts: ["api.github.com"],
};

describe("the secret request card", () => {
	it("requires a value, description, hosts and at least one location on a substitute engine", () => {
		const onAnswer = vi.fn(async () => undefined);
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={{ ...request, description: "", hosts: [] }}
				substitutes
				onAnswer={onAnswer}
				onCancel={onCancel}
			/>,
		);
		const save = screen.getByRole("button", { name: "Save secret" });
		expect(save).toBeDisabled();
		expect(screen.getByText(/allowed hosts \(required\)/)).toBeInTheDocument();
		expect(screen.getByText(/A secret with no hosts cannot be used/)).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-sub-headers")).toBeChecked();
		expect(screen.getByTestId("secret-request-sub-query")).not.toBeChecked();
		expect(screen.getByTestId("secret-request-sub-body")).not.toBeChecked();
		expect(screen.getByTestId("secret-request-placeholder")).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-format")).toBeInTheDocument();
		expect(screen.queryByText("Commands can read this value.")).toBeNull();
		fireEvent.change(screen.getByTestId("secret-request-description"), {
			target: { value: "release token" },
		});
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		expect(save).toBeDisabled();
		fireEvent.change(screen.getByTestId("secret-request-hosts"), {
			target: { value: "API.GitHub.com, github.com" },
		});
		expect(save).toBeEnabled();
		fireEvent.click(screen.getByTestId("secret-request-sub-headers"));
		expect(save).toBeDisabled();
		expect(screen.getByText(/Choose at least one location/)).toBeInTheDocument();
		expect(screen.queryByTestId("secret-query-body-warning")).toBeNull();
		fireEvent.click(screen.getByTestId("secret-request-sub-query"));
		expect(save).toBeEnabled();
		expect(screen.getByTestId("secret-query-body-warning")).toHaveTextContent(
			"Query and body values can appear in upstream logs, browser history, or caches.",
		);
		fireEvent.click(screen.getByTestId("secret-request-sub-body"));
		expect(screen.getByTestId("secret-query-body-warning")).toBeInTheDocument();
	});

	it("submits substitution, placeholder and format with the answer in the chosen scope", async () => {
		const onAnswer = vi.fn(async () => undefined);
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={{
					...request,
					substitution: { headers: false, query: true, body: false },
					placeholder: "123456789",
					format: "9-digit ID number",
				}}
				substitutes
				onAnswer={onAnswer}
				onCancel={onCancel}
			/>,
		);
		expect(screen.getByTestId("secret-request-sub-headers")).not.toBeChecked();
		expect(screen.getByTestId("secret-request-sub-query")).toBeChecked();
		expect(screen.getByTestId("secret-request-sub-body")).not.toBeChecked();
		expect(screen.getByTestId("secret-request-placeholder")).toHaveValue("123456789");
		expect(screen.getByTestId("secret-request-format")).toHaveValue("9-digit ID number");
		expect(screen.getByTestId("secret-query-body-warning")).toBeInTheDocument();
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		fireEvent.change(screen.getByTestId("secret-request-placeholder"), {
			target: { value: "ph_123" },
		});
		fireEvent.change(screen.getByTestId("secret-request-format"), {
			target: { value: "  form ID  " },
		});
		fireEvent.click(screen.getByRole("button", { name: "Every workspace" }));
		expect(screen.getByText("Every workspace will be able to use it.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		await waitFor(() =>
			expect(onAnswer).toHaveBeenCalledWith("s1", {
				value: "ghp_secret",
				description: "A read-only token for the release script",
				hosts: ["api.github.com"],
				scope: "global",
				substitution: { headers: false, query: true, body: false },
				placeholder: "ph_123",
				format: "form ID",
			}),
		);
		fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
		await waitFor(() => expect(onCancel).toHaveBeenCalledWith("s1"));
	});

	it("has no other way out than Cancel request", () => {
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretCard request={request} onAnswer={async () => undefined} onCancel={onCancel} />,
		);
		fireEvent.keyDown(screen.getByTestId("secret-request-value"), { key: "Escape" });
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("keeps Options closed for the usual suggestion and opens them for an unusual one", () => {
		const nothing = async (): Promise<void> => undefined;
		const card = (extra: object) => (
			<SecretCard
				request={{ ...request, placeholder: "$ACORND_GITHUB_TOKEN", ...extra }}
				substitutes
				onAnswer={nothing}
				onCancel={nothing}
			/>
		);
		const options = () => screen.getByText("Options").closest("details");
		for (const [extra, open] of [
			[{}, false],
			[{ substitution: { headers: true, query: false, body: false } }, false],
			[{ substitution: { headers: true, query: true, body: false } }, true],
			[{ placeholder: "123456789" }, true],
			[{ format: "9 digits" }, true],
		] as const) {
			const { unmount } = render(card(extra));
			expect(options()?.open).toBe(open);
			unmount();
		}
	});

	it("shows what the secret is for as text, and asks for it when the agent gave none", () => {
		const nothing = async (): Promise<void> => undefined;
		const { unmount } = render(
			<SecretCard request={request} onAnswer={nothing} onCancel={nothing} />,
		);
		expect(screen.getByTestId("secret-request-description").tagName).toBe("SPAN");
		unmount();
		render(
			<SecretCard
				request={{ ...request, description: undefined }}
				onAnswer={nothing}
				onCancel={nothing}
			/>,
		);
		expect(screen.getByTestId("secret-request-description").tagName).toBe("INPUT");
	});

	it("saves on Enter in the hosts field", async () => {
		const onAnswer = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={{ ...request, existing: true }}
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		fireEvent.keyDown(screen.getByTestId("secret-request-hosts"), { key: "Enter" });
		await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
	});

	it("hides placeholder and format on an environment engine and sends no placeholder claim", async () => {
		const onAnswer = vi.fn(
			async (
				_requestId: string,
				_input: SecretAnswerInput | SecretRemoveInput,
			): Promise<void> => undefined,
		);
		render(
			<SecretCard
				request={{
					...request,
					hosts: [],
					substitution: { headers: true, query: false, body: false },
					placeholder: "ph_123",
					format: "ignored hint",
				}}
				substitutes={false}
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		expect(screen.queryByTestId("secret-request-placeholder")).toBeNull();
		expect(screen.queryByTestId("secret-request-format")).toBeNull();
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent(
			"sandbox environment",
		);
		expect(screen.getByText("Commands can read this value.")).toBeInTheDocument();
		expect(screen.queryByText("Options")).toBeNull();
		expect(screen.queryByText("substitute in")).toBeNull();
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
		const input = onAnswer.mock.calls[0]?.[1];
		expect(input).toEqual({
			value: "ghp_secret",
			description: "A read-only token for the release script",
			hosts: [],
			scope: "workspace",
			substitution: { headers: true, query: false, body: false },
		});
		expect(input).not.toHaveProperty("placeholder");
		expect(input).not.toHaveProperty("format");
	});

	it("offers no locations or query and body warning without a secrets proxy", () => {
		render(
			<SecretCard
				request={{ ...request, substitution: { headers: true, query: true, body: true } }}
				substitutes={false}
				onAnswer={async () => undefined}
				onCancel={async () => undefined}
			/>,
		);
		expect(screen.queryByTestId("secret-request-sub-query")).toBeNull();
		expect(screen.queryByTestId("secret-query-body-warning")).toBeNull();
	});

	it("saves only headers when there is no secrets proxy", async () => {
		const onAnswer = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={{ ...request, substitution: { headers: false, query: true, body: true } }}
				substitutes={false}
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		fireEvent.change(screen.getByTestId("secret-request-value"), { target: { value: "v" } });
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		await waitFor(() =>
			expect(onAnswer).toHaveBeenCalledWith(
				"s1",
				expect.objectContaining({
					substitution: { headers: true, query: false, body: false },
				}),
			),
		);
	});

	it("allows a blank value for an existing secret and keeps the stored value", async () => {
		const onAnswer = vi.fn(async () => undefined);
		render(
			<SecretCard
				request={{
					...request,
					existing: true,
					placeholder: "$ACORND_GITHUB_TOKEN",
				}}
				substitutes
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		expect(screen.getByTestId("secret-request-value")).toHaveAttribute(
			"placeholder",
			"blank keeps the stored value",
		);
		const save = screen.getByRole("button", { name: "Save secret" });
		expect(save).toBeEnabled();
		fireEvent.click(save);
		await waitFor(() =>
			expect(onAnswer).toHaveBeenCalledWith("s1", {
				value: "",
				description: "A read-only token for the release script",
				hosts: ["api.github.com"],
				scope: "workspace",
				substitution: { headers: true, query: false, body: false },
				placeholder: "$ACORND_GITHUB_TOKEN",
				format: "",
			}),
		);
	});

	it("shows a server refusal on the card and keeps the entered fields", async () => {
		const refusal =
			"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";
		const onAnswer = vi.fn(async () => {
			throw new Error(refusal);
		});
		render(
			<SecretCard
				request={{ ...request, placeholder: "$ACORND_GITHUB_TOKEN" }}
				substitutes
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		fireEvent.change(screen.getByTestId("secret-request-placeholder"), {
			target: { value: "123456789" },
		});
		fireEvent.change(screen.getByTestId("secret-request-format"), {
			target: { value: "9-digit ID number" },
		});
		fireEvent.click(screen.getByTestId("secret-request-sub-query"));
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(refusal);
		expect(alert).not.toHaveTextContent("ghp_secret");
		expect(screen.getByTestId("secret-request-card")).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-value")).toHaveValue("ghp_secret");
		expect(screen.getByTestId("secret-request-placeholder")).toHaveValue("123456789");
		expect(screen.getByTestId("secret-request-format")).toHaveValue("9-digit ID number");
		expect(screen.getByTestId("secret-request-sub-query")).toBeChecked();
	});
});

describe("the masked secret input", () => {
	it("is a masked text field with a reveal toggle and manager opt-outs", () => {
		const { rerender } = render(
			<SecretInput value="abc" onChange={() => undefined} aria-label="Secret value" />,
		);
		const input = screen.getByLabelText("Secret value");
		expect(input).toHaveAttribute("type", "text");
		expect(input).toHaveAttribute("data-bwignore", "true");
		expect(input).toHaveAttribute("autocomplete", "off");
		const toggle = screen.getByRole("button", { name: "Show secret" });
		expect(toggle).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(toggle);
		expect(screen.getByRole("button", { name: "Hide secret" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(screen.queryByText("•••")).toBeNull();
		rerender(<SecretInput value="abc" onChange={() => undefined} aria-label="Secret value" />);
	});

	it("draws bullets where the browser cannot mask text", () => {
		const original = CSS.supports;
		CSS.supports = () => false;
		try {
			render(
				<SecretInput value="abc" onChange={() => undefined} aria-label="Secret value" />,
			);
			expect(screen.getByText("•••")).toBeInTheDocument();
			expect(screen.getByLabelText("Secret value").style.color).toBe("transparent");
		} finally {
			CSS.supports = original;
		}
	});
});
