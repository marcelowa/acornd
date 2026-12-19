import { useEffect, useState } from "react";

export function useNow(intervalMs = 60_000): Date {
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(new Date()), intervalMs);
		return () => window.clearInterval(timer);
	}, [intervalMs]);
	return now;
}

export const STALE_AFTER_MINUTES = 30;

export type RunState = "running" | "stale" | "idle";

export function runState(
	running: boolean,
	updatedAt: number | Date | undefined,
	now: Date = new Date(),
): RunState {
	if (!running) return "idle";
	if (updatedAt === undefined) return "running";
	const time = updatedAt instanceof Date ? updatedAt.getTime() : updatedAt;
	if (!Number.isFinite(time) || time <= 0) return "running";
	return now.getTime() - time > STALE_AFTER_MINUTES * 60_000 ? "stale" : "running";
}
