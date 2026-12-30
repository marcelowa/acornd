/** Parse an http(s) link, refusing other schemes before they reach a browser or native opener. */
export type HttpUrlResult =
	| { ok: true; url: URL }
	| { ok: false; error: "url is required" | "url is not valid" | "url must be http or https" };

export function parseHttpUrl(value: string, base?: string): HttpUrlResult {
	const trimmed = value.trim();
	if (trimmed === "") return { ok: false, error: "url is required" };
	let url: URL;
	try {
		url = base === undefined ? new URL(trimmed) : new URL(trimmed, base);
	} catch {
		return { ok: false, error: "url is not valid" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return { ok: false, error: "url must be http or https" };
	}
	return { ok: true, url };
}
