export type MobileGatewayOrigin = { ok: true; origin: string } | { ok: false; error: string };

/** Validate the mobile gateway address and return its https origin, matching core's rules. */
export function normalizeGatewayOrigin(input: string): MobileGatewayOrigin {
	const trimmed = input.trim();
	if (trimmed === "") return { ok: false, error: "Gateway address is required" };
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return { ok: false, error: "Gateway address must start with https://" };
	}
	if (url.protocol !== "https:") {
		return { ok: false, error: "Gateway address must use https://" };
	}
	if (url.hostname === "") return { ok: false, error: "Gateway address needs a host" };
	if (url.username !== "" || url.password !== "") {
		return { ok: false, error: "Gateway address must not include a username or password" };
	}
	if (url.search !== "" || url.hash !== "") {
		return { ok: false, error: "Gateway address must not include a query or fragment" };
	}
	if (url.pathname !== "/" && url.pathname !== "") {
		return { ok: false, error: "Gateway address must not include a path" };
	}
	return { ok: true, origin: url.origin };
}
