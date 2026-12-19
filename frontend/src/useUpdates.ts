import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type {
	ApplyUpdateOptions,
	UpdateRelease,
	UpdateSettingsInput,
	UpdateStatus,
} from "./bridge";
import { trackBuild, type UpdateSummaryView } from "./updatesData";

function mergeSummary(
	previous: UpdateStatus | undefined,
	summary: UpdateSummaryView,
): UpdateStatus {
	if (previous !== undefined) {
		return {
			...previous,
			current: summary.current !== "" ? summary.current : previous.current,
			latest: summary.latest !== "" ? summary.latest : previous.latest,
			available: summary.available,
			failed: summary.failed,
			restartRequired: summary.restartRequired,
		};
	}
	return {
		current: summary.current,
		latest: summary.latest,
		notes: "",
		channel: "",
		autoCheck: false,
		checking: false,
		available: summary.available,
		failed: summary.failed,
		restartRequired: summary.restartRequired,
		backups: [],
		downloadSize: 0,
		workerSize: 0,
		runsActive: false,
		runs: [],
	};
}

export interface UpdatesController {
	status: UpdateStatus | undefined;
	loading: boolean;
	error: string | null;
	applying: boolean;
	busy: string | null;
	refresh: () => Promise<void>;
	check: () => Promise<void>;
	apply: (options?: ApplyUpdateOptions) => Promise<void>;
	restart: () => Promise<void>;
	rollback: () => Promise<void>;
	setSettings: (settings: UpdateSettingsInput) => Promise<void>;
	clearError: () => void;
}

export function useUpdates(
	enabled: boolean,
	gatewayId: string | undefined,
	summary?: UpdateSummaryView | undefined,
): UpdatesController {
	const [status, setStatus] = useState<UpdateStatus | undefined>(undefined);
	const [loading, setLoading] = useState(enabled);
	const [error, setError] = useState<string | null>(null);
	const [applying, setApplying] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const requestRef = useRef(0);
	const trackedBuildRef = useRef<string | undefined>(undefined);
	const summaryRef = useRef<string>("");

	const fetchStatus = useCallback(async (): Promise<void> => {
		const request = ++requestRef.current;
		try {
			const next = await desktopBridge().updateStatus();
			if (request !== requestRef.current) return;
			setStatus(next);
		} catch (caught) {
			if (request !== requestRef.current) return;
			throw caught;
		}
	}, []);

	useEffect(() => {
		if (!enabled) {
			setStatus(undefined);
			setLoading(false);
			return;
		}
		let alive = true;
		setStatus(undefined);
		setError(null);
		setLoading(true);
		const load = async (initial: boolean): Promise<void> => {
			const request = ++requestRef.current;
			try {
				const next = await desktopBridge().updateStatus();
				if (!alive || request !== requestRef.current) return;
				setStatus(next);
				if (initial) setError(null);
			} catch (caught) {
				if (!alive || request !== requestRef.current) return;
				if (initial) setError(errorSentence(caught));
			} finally {
				if (alive && initial) setLoading(false);
			}
		};
		void load(true);
		const timer = window.setInterval(() => void load(false), 15 * 60 * 1000);
		return () => {
			alive = false;
			window.clearInterval(timer);
			requestRef.current += 1;
		};
	}, [enabled, gatewayId]);

	useEffect(() => {
		if (!enabled || summary === undefined) return;
		const signature = `${summary.current}\u0000${summary.latest}\u0000${summary.available}\u0000${summary.failed}\u0000${summary.restartRequired}`;
		if (signature === summaryRef.current) return;
		const hadSummary = summaryRef.current !== "";
		summaryRef.current = signature;
		setStatus((previous) => mergeSummary(previous, summary));
		if (hadSummary) {
			void fetchStatus().catch((caught: unknown) => setError(errorSentence(caught)));
		}
	}, [enabled, summary, fetchStatus]);

	const statusBuild = status?.current;
	const summaryBuild = summary?.current;
	useEffect(() => {
		const current = statusBuild ?? summaryBuild;
		const tracked = trackBuild(trackedBuildRef.current, current);
		if (tracked.seen !== trackedBuildRef.current) trackedBuildRef.current = tracked.seen;
		if (tracked.reload) window.location.reload();
	}, [statusBuild, summaryBuild]);

	const run = useCallback(
		async (kind: string, action: () => Promise<UpdateStatus | undefined>): Promise<void> => {
			if (busy !== null || applying) return;
			setBusy(kind);
			setError(null);
			if (kind === "apply") setApplying(true);
			const request = requestRef.current;
			try {
				const next = await action();
				if (next !== undefined && request === requestRef.current) setStatus(next);
			} catch (caught) {
				if (request === requestRef.current) setError(errorSentence(caught));
			} finally {
				setBusy(null);
				if (kind === "apply") setApplying(false);
			}
		},
		[busy, applying],
	);

	const refresh = useCallback(
		() => run("refresh", async () => await desktopBridge().updateStatus()),
		[run],
	);
	const check = useCallback(
		() => run("check", async () => await desktopBridge().checkUpdate()),
		[run],
	);
	const apply = useCallback(
		(options?: ApplyUpdateOptions) =>
			run("apply", async () => await desktopBridge().applyUpdate(options)),
		[run],
	);
	const restart = useCallback(
		() =>
			run("restart", async () => {
				await desktopBridge().restartUpdate();
				return undefined;
			}),
		[run],
	);
	const rollback = useCallback(
		() => run("rollback", async () => await desktopBridge().rollbackUpdate()),
		[run],
	);
	const setSettings = useCallback(
		(settings: UpdateSettingsInput) =>
			run("settings", async () => await desktopBridge().setUpdateSettings(settings)),
		[run],
	);

	return {
		status,
		loading,
		error,
		applying,
		busy,
		refresh,
		check,
		apply,
		restart,
		rollback,
		setSettings,
		clearError: useCallback(() => setError(null), []),
	};
}

export type { UpdateRelease };
