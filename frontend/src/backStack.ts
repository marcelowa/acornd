interface Closer {
	id: number;
	close: () => void;
}

const closers: Closer[] = [];
let nextId = 1;
let guardEnabled = false;
let guardArmed = false;
let ignoreNextPop = false;

function onGuardPop(): void {
	if (!guardArmed) return;
	if (ignoreNextPop) {
		ignoreNextPop = false;
		return;
	}
	guardArmed = false;
	closeTopCloser();
	if (closers.length > 0) armGuard();
}

function armGuard(): void {
	if (!guardEnabled || guardArmed || typeof window === "undefined") return;
	guardArmed = true;
	const previous = window.history.state;
	window.history.pushState(
		{
			...(typeof previous === "object" && previous !== null ? previous : {}),
			__acorndBackGuard: true,
		},
		"",
		window.location.href,
	);
	window.addEventListener("popstate", onGuardPop);
}

function releaseGuard(): void {
	if (!guardArmed || typeof window === "undefined") return;
	guardArmed = false;
	window.removeEventListener("popstate", onGuardPop);
	ignoreNextPop = true;
	window.history.back();
}

export function setBackGuardEnabled(enabled: boolean): void {
	guardEnabled = enabled;
	if (enabled) {
		if (closers.length > 0) armGuard();
	} else if (guardArmed) {
		releaseGuard();
	}
}

export function registerBackCloser(close: () => void): () => void {
	const entry: Closer = { id: nextId, close };
	nextId += 1;
	closers.push(entry);
	armGuard();
	return () => {
		const index = closers.findIndex((item) => item.id === entry.id);
		if (index < 0) return;
		closers.splice(index, 1);
		if (closers.length === 0) releaseGuard();
	};
}

export function closeTopCloser(): boolean {
	const top = closers[closers.length - 1];
	if (top === undefined) return false;
	top.close();
	return true;
}
