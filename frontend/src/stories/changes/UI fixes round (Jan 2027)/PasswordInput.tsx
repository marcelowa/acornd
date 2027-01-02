import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";

/** A real password field (password managers keep working) with the app's eye button. */
export function PasswordInput(props: ComponentProps<"input">) {
	const [shown, setShown] = useState(false);
	return (
		<div className="secret-input">
			<input
				{...props}
				type={shown ? "text" : "password"}
				className="gw-input secret-input-field"
			/>
			<button
				type="button"
				className="secret-reveal"
				aria-label={shown ? "Hide password" : "Show password"}
				aria-pressed={shown}
				aria-controls={props.id}
				onClick={() => setShown((value) => !value)}
				data-testid={`${props.id}-reveal`}
			>
				{shown ? (
					<EyeOff aria-hidden="true" className="size-4" />
				) : (
					<Eye aria-hidden="true" className="size-4" />
				)}
			</button>
		</div>
	);
}
