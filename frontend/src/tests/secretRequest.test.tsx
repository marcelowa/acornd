import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
	it("requires a value, description and hosts on a substitute engine", () => {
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
	});

	it("submits the value to the request in the chosen scope and cancels", async () => {
		const onAnswer = vi.fn(async () => undefined);
		const onCancel = vi.fn(async () => undefined);
		render(
			<SecretRequestDialog
				request={request}
				substitutes={false}
				onAnswer={onAnswer}
				onCancel={onCancel}
			/>,
		);
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Every workspace" }));
		expect(screen.getByText("Every workspace will be able to use it.")).toBeInTheDocument();
		expect(screen.getByText(/enters this sandbox's environment/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		await waitFor(() =>
			expect(onAnswer).toHaveBeenCalledWith("s1", {
				value: "ghp_secret",
				description: "A read-only token for the release script",
				hosts: ["api.github.com"],
				scope: "global",
			}),
		);
		fireEvent.click(screen.getByRole("button", { name: "Not now" }));
		await waitFor(() => expect(onCancel).toHaveBeenCalledWith("s1"));
	});

	it("shows a save refusal on the card", async () => {
		const onAnswer = vi.fn(async () => {
			throw new Error("gateway: vault refused");
		});
		render(
			<SecretRequestDialog
				request={request}
				onAnswer={onAnswer}
				onCancel={async () => undefined}
			/>,
		);
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "ghp_secret" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("gateway: vault refused");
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
