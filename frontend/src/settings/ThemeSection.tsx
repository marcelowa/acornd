import type { ThemeChoice } from "../preferences";
import { useThemePreference } from "../preferences";

export function ThemeSection({
	themeChoice,
	onThemeChange,
}: {
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
}) {
	const fallback = useThemePreference();
	const value = themeChoice ?? fallback.themeChoice;
	const change = onThemeChange ?? fallback.setThemeChoice;
	const choices: ThemeChoice[] = ["light", "dark", "system"];
	return (
		<div className="card" data-testid="settings-theme">
			<h3 className="card-h">Theme</h3>
			<div className="seg" role="group" aria-label="Theme" style={{ width: 240 }}>
				{choices.map((choice) => (
					<button
						type="button"
						key={choice}
						className={value === choice ? "on" : ""}
						aria-pressed={value === choice}
						onClick={() => change(choice)}
						data-testid={`theme-${choice}`}
					>
						{choice === "light" ? "Light" : choice === "dark" ? "Dark" : "System"}
					</button>
				))}
			</div>
		</div>
	);
}
