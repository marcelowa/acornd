import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { desktopBridge } from "./bridge";
import { loadFonts } from "./fonts";
import "./styles/tailwind.css";
import "./styles/tokens.css";
import "./styles/app.css";

await loadFonts();
await desktopBridge().initialize();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
