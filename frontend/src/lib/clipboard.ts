/** Copy text to the clipboard. Uses the async clipboard when it exists, then the old selection path. */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (
			navigator.clipboard !== undefined &&
			typeof navigator.clipboard.writeText === "function"
		) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Permission can be denied; try the document selection fallback below.
	}
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.top = "-1000px";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const copied = document.execCommand("copy");
		document.body.removeChild(area);
		return copied;
	} catch {
		return false;
	}
}
