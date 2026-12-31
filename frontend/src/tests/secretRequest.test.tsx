import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SecretAnswerInput } from "../bridge";
import { SecretRequestDialog } from "../components/SecretRequestDialog";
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
			<SecretRequestDialog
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
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent("headers");
		expect(screen.getByTestId("secret-request-placeholder")).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-format")).toBeInTheDocument();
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
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent(
			"api.github.com, github.com · headers",
		);
		fireEvent.click(screen.getByTestId("secret-request-sub-headers"));
		expect(save).toBeDisabled();
		expect(screen.getByText(/Choose at least one location/)).toBeInTheDocument();
		expect(screen.queryByTestId("secret-query-body-warning")).toBeNull();
		fireEvent.click(screen.getByTestId("secret-request-sub-query"));
		expect(save).toBeEnabled();
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent(
			"api.github.com, github.com · query",
		);
		expect(screen.getByTestId("secret-query-body-warning")).toHaveTextContent(
			"Query and body values can appear in upstream logs, browser history, or caches.",
		);
		fireEvent.click(screen.getByTestId("secret-request-sub-body"));
		expect(screen.getByTestId("secret-query-body-warning")).toBeInTheDocument();
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent(
			"api.github.com, github.com · query, body",
		);
	});

	it("submits substitution, placeholder and format with the answer in the chosen scope", async () => {
		const onAnswer = vi.fn(async () => undefined);
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretRequestDialog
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
		expect(screen.getByTestId("secret-request-destination")).toHaveTextContent(
			"api.github.com · query",
		);
		expect(screen.getByTestId("secret-query-body-warning")).toBeInTheDocument();
		expect(screen.getByText(/these hosts and locations/)).toBeInTheDocument();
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

	it("stays open on Escape and on a click outside", () => {
		const onCancel = vi.fn(async () => undefined);
		const { container } = render(
			<SecretRequestDialog
				request={request}
				onAnswer={async () => undefined}
				onCancel={onCancel}
			/>,
		);
		fireEvent.keyDown(window, { key: "Escape" });
		const backdrop = container.querySelector(".scrim");
		expect(backdrop).not.toBeNull();
		fireEvent.click(backdrop as Element);
		expect(onCancel).not.toHaveBeenCalled();
		expect(screen.getByTestId("secret-request-dialog")).toBeInTheDocument();
	});

	it("hides placeholder and format on an environment engine and sends no placeholder claim", async () => {
		const onAnswer = vi.fn(
			async (_requestId: string, _input: SecretAnswerInput): Promise<void> => undefined,
		);
		render(
			<SecretRequestDialog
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
		expect(screen.getByText(/enters this sandbox's environment/)).toBeInTheDocument();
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

	it("allows a blank value for an existing secret and keeps the stored value", async () => {
		const onAnswer = vi.fn(async () => undefined);
		render(
			<SecretRequestDialog
				request={{
					...request,
					existing: true,
					placeholder: "$MSB_GITHUB_TOKEN",
				}}
				substitutes
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		expect(screen.getByTestId("secret-request-value")).toHaveAttribute(
			"placeholder",
			"leave blank to keep the stored value",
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
				placeholder: "$MSB_GITHUB_TOKEN",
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
			<SecretRequestDialog
				request={{ ...request, placeholder: "$MSB_GITHUB_TOKEN" }}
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
		expect(screen.getByTestId("secret-request-dialog")).toBeInTheDocument();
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
