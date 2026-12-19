import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type Dispatch,
	type SetStateAction,
} from "react";
import { errorSentence } from "../bridge";

export interface PaneResource<T> {
	data: T | null;
	setData: Dispatch<SetStateAction<T | null>>;
	loading: boolean;
	error: string | null;
	setError: Dispatch<SetStateAction<string | null>>;
	refresh: (initial?: boolean) => Promise<void>;
	currentGeneration: () => number;
	isCurrent: (generation: number) => boolean;
}

/**
 * Load one settings resource for the active gateway. Every request carries the pane's
 * lifetime generation so a slow answer from a previous gateway cannot overwrite this one.
 */
export function usePaneResource<T>(
	gatewayId: string | undefined,
	load: () => Promise<T>,
): PaneResource<T> {
	const [data, setData] = useState<T | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const requestRef = useRef(0);
	const generationRef = useRef(0);
	const loadRef = useRef(load);
	loadRef.current = load;

	const refresh = useCallback(async (initial = false): Promise<void> => {
		const request = ++requestRef.current;
		if (initial) setLoading(true);
		setError(null);
		try {
			const next = await loadRef.current();
			if (request !== requestRef.current) return;
			setData(next);
		} catch (caught) {
			if (request !== requestRef.current) return;
			setError(errorSentence(caught));
		} finally {
			if (initial && request === requestRef.current) setLoading(false);
		}
	}, []);

	useEffect(() => {
		generationRef.current += 1;
		setData(null);
		setError(null);
		setLoading(true);
		void refresh(true);
		return () => {
			requestRef.current += 1;
			generationRef.current += 1;
		};
	}, [gatewayId, refresh]);

	return {
		data,
		setData,
		loading,
		error,
		setError,
		refresh,
		currentGeneration: () => generationRef.current,
		isCurrent: (generation: number) => generationRef.current === generation,
	};
}
