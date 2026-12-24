import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { Button } from "./primitives";

export function CopyButton({
	value,
	label,
	testId,
}: {
	value: string;
	label: string;
	testId: string;
}) {
	const [copied, setCopied] = useState(false);
	const timer = useRef<number | undefined>(undefined);

	useEffect(
		() => () => {
			if (timer.current !== undefined) window.clearTimeout(timer.current);
		},
		[],
	);

	const copy = (): void => {
		void copyText(value).then((ok) => {
			if (!ok) return;
			setCopied(true);
			if (timer.current !== undefined) window.clearTimeout(timer.current);
			timer.current = window.setTimeout(() => setCopied(false), 1200);
		});
	};

	return (
		<Button className="btn-sm" onClick={copy} data-testid={testId}>
			{copied ? "Copied" : label}
		</Button>
	);
}
