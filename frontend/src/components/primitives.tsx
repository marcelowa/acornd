import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Dot({ tone }: { tone: string }) {
	return <span className={`dot ${tone}`} aria-hidden="true" />;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: "default" | "primary" | "ghost";
};

export function Button({ variant = "default", className = "", ...rest }: ButtonProps) {
	const cls = ["btn", variant === "default" ? "" : variant, className].filter(Boolean).join(" ");
	return <button type="button" className={cls} {...rest} />;
}

export function Chip({
	mono = false,
	children,
	className = "",
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { mono?: boolean }) {
	const cls = ["chip", mono ? "mono" : "", className].filter(Boolean).join(" ");
	return (
		<button type="button" className={cls} {...rest}>
			{children}
			<span className="tri" aria-hidden="true" />
		</button>
	);
}

export function StaticChip({ mono = false, children }: { mono?: boolean; children: ReactNode }) {
	return (
		<span className={["chip", mono ? "mono" : ""].filter(Boolean).join(" ")}>{children}</span>
	);
}

export function Kbd({ children }: { children: ReactNode }) {
	return <span className="kbd">{children}</span>;
}

export function Tag({ tone, children }: { tone?: "ok" | "warn" | "mute"; children: ReactNode }) {
	return <span className={["tag", tone ?? ""].filter(Boolean).join(" ")}>{children}</span>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div className="sec">
			<div className="sec-h">{title}</div>
			{children}
		</div>
	);
}
