import interUrl from "./assets/fonts/inter.woff2?url";
import jbm400Url from "./assets/fonts/jbm-400.woff2?url";
import jbm500Url from "./assets/fonts/jbm-500.woff2?url";
import jbm700Url from "./assets/fonts/jbm-700.woff2?url";

interface FaceSpec {
	family: string;
	url: string;
	weight: string;
}

const faces: FaceSpec[] = [
	{ family: "Inter", url: interUrl, weight: "100 900" },
	{ family: "JetBrains Mono", url: jbm400Url, weight: "400" },
	{ family: "JetBrains Mono", url: jbm500Url, weight: "500" },
	{ family: "JetBrains Mono", url: jbm700Url, weight: "700" },
];

/**
 * Register the bundled fonts from bytes. Fetching the woff2 files as ArrayBuffers works in
 * every environment we run tests in, including headless WebKit and Chromium without system
 * fonts. The faces are bundled assets either way, so the pixels never depend on the machine.
 */
export async function loadFonts(): Promise<void> {
	if (
		typeof window === "undefined" ||
		typeof FontFace === "undefined" ||
		typeof fetch !== "function"
	) {
		return;
	}
	await Promise.all(
		faces.map(async (spec) => {
			const bytes = await fetch(spec.url).then((response) => response.arrayBuffer());
			const face = new FontFace(spec.family, bytes, { weight: spec.weight, style: "normal" });
			await face.load();
			document.fonts.add(face);
		}),
	);
}
