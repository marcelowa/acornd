import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretsAnswer } from "../bridgeContract";

async function freshSecrets(options: { admin?: boolean; answer?: Partial<SecretsAnswer> } = {}) {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { createPreviewBridge } = await import("../bridgePreview");
	const bridge = createPreviewBridge({
		capabilities: { host: "web" },
		layout: "wide",
	});
	window.__ACORND_TEST_BRIDGE__ = bridge;
	const listed = { ...(await bridge.listSecrets("acornd")), ...options.answer };
	vi.spyOn(bridge, "listSecrets").mockResolvedValue(listed);
	const put = vi.spyOn(bridge, "putSecret");
	const [{ SettingsCacheProvider }, { RealSecretsPane }] = await Promise.all([
		import("../settings/settingsCache"),
		import("../settings/RealSecretsPane"),
	]);
	const count = vi.fn();
	render(
		<SettingsCacheProvider>
			<RealSecretsPane
				gatewayId="coding"
				workspace="acornd"
				admin={options.admin ?? true}
				onCount={count}
			/>
		</SettingsCacheProvider>,
	);
	const name = listed.global[0]?.name ?? "";
	const user = userEvent.setup();
	const edit = async (): Promise<void> => {
		await user.click(await screen.findByTestId(`secret-global-row-${name}`));
		await user.click(screen.getByTestId("secret-detail-edit"));
	};
	return { user, put, count, name, edit };
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	vi.restoreAllMocks();
});

describe("Secrets pane Edit", () => {
	it("saves a global secret without a value, which keeps the stored one", async () => {
		const { user, put, edit } = await freshSecrets();
		await edit();
		await user.click(screen.getByTestId("secret-save"));
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		expect(put.mock.calls[0]?.[1]).toBe("global");
		expect(put.mock.calls[0]?.[2]).not.toHaveProperty("value");
	});

	it("needs a value to copy a global secret to this workspace", async () => {
		const { user, put, edit } = await freshSecrets();
		await edit();
		await user.click(screen.getByTestId("secret-only-here"));
		expect(screen.getByTestId("secret-save")).toBeDisabled();
		await user.type(screen.getByTestId("secret-value"), "mine");
		await user.click(screen.getByTestId("secret-save"));
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		expect(put.mock.calls[0]?.[1]).toBe("workspace");
	});

	it("gives a non-admin only this workspace for a global secret", async () => {
		const { edit } = await freshSecrets({ admin: false });
		await edit();
		expect(screen.getByTestId("secret-applies-to")).toHaveTextContent("Only acornd");
		expect(screen.queryByTestId("secret-only-here")).not.toBeInTheDocument();
	});

	it("offers a non-admin no global add or forget", async () => {
		const { user, name } = await freshSecrets({ admin: false });
		await user.click(await screen.findByTestId(`secret-global-row-${name}`));
		expect(screen.getByTestId("secret-detail-edit")).toBeInTheDocument();
		expect(screen.queryByTestId("secret-detail-forget")).not.toBeInTheDocument();
		expect(screen.queryByTestId("secret-add-global")).not.toBeInTheDocument();
		expect(screen.getByTestId("secret-add")).toBeInTheDocument();
	});

	it("offers no workspace secrets or count without a sandbox", async () => {
		const { count, edit } = await freshSecrets({ answer: { noSecrets: true } });
		await edit();
		expect(screen.getByText("Secrets need a sandbox.")).toBeInTheDocument();
		expect(screen.queryByTestId("secret-add")).not.toBeInTheDocument();
		expect(screen.getByTestId("secret-applies-to")).toHaveTextContent("All workspaces");
		expect(count).toHaveBeenLastCalledWith(undefined);
	});
});
