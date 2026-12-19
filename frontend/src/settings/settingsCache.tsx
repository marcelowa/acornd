import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useReducer,
	useRef,
	type ReactNode,
} from "react";
import { errorSentence } from "../bridge";

interface CacheEntry {
	data: unknown;
	hasData: boolean;
	error: string | null;
	loading: boolean;
	version: number;
	listeners: Set<() => void>;
}

export interface CacheSnapshot<T> {
	data: T | undefined;
	hasData: boolean;
	error: string | null;
	loading: boolean;
}

export interface SettingsCacheStore {
	snapshot<T>(key: string): CacheSnapshot<T>;
	ensure<T>(key: string, load: () => Promise<T>): Promise<void>;
	refresh<T>(key: string, load: () => Promise<T>): Promise<void>;
	setData<T>(key: string, data: T): void;
	subscribe(key: string, listener: () => void): () => void;
}

function createStore(): SettingsCacheStore {
	const entries = new Map<string, CacheEntry>();

	const notify = (entry: CacheEntry): void => {
		for (const listener of [...entry.listeners]) listener();
	};

	const ensureEntry = (key: string): CacheEntry => {
		const existing = entries.get(key);
		if (existing !== undefined) return existing;
		const created: CacheEntry = {
			data: undefined,
			hasData: false,
			error: null,
			loading: false,
			version: 0,
			listeners: new Set(),
		};
		entries.set(key, created);
		return created;
	};

	const run = <T,>(key: string, load: () => Promise<T>, force: boolean): Promise<void> => {
		const entry = ensureEntry(key);
		if (!force && (entry.hasData || entry.error !== null || entry.loading)) {
			return Promise.resolve();
		}
		const version = ++entry.version;
		entry.loading = true;
		if (force) entry.error = null;
		notify(entry);
		return load().then(
			(value) => {
				if (entry.version !== version) return;
				entry.data = value;
				entry.hasData = true;
				entry.error = null;
				entry.loading = false;
				notify(entry);
			},
			(caught: unknown) => {
				if (entry.version !== version) return;
				entry.error = errorSentence(caught);
				entry.loading = false;
				notify(entry);
			},
		);
	};

	return {
		snapshot<T>(key: string): CacheSnapshot<T> {
			const entry = entries.get(key);
			if (entry === undefined) {
				return { data: undefined, hasData: false, error: null, loading: true };
			}
			return {
				data: entry.hasData ? (entry.data as T) : undefined,
				hasData: entry.hasData,
				error: entry.error,
				loading: entry.loading,
			};
		},
		ensure<T>(key: string, load: () => Promise<T>): Promise<void> {
			return run(key, load, false);
		},
		refresh<T>(key: string, load: () => Promise<T>): Promise<void> {
			return run(key, load, true);
		},
		setData<T>(key: string, data: T): void {
			const entry = ensureEntry(key);
			entry.version += 1;
			entry.data = data;
			entry.hasData = true;
			entry.error = null;
			entry.loading = false;
			notify(entry);
		},
		subscribe(key: string, listener: () => void): () => void {
			const entry = ensureEntry(key);
			entry.listeners.add(listener);
			return () => {
				entry.listeners.delete(listener);
			};
		},
	};
}

const SettingsCacheContext = createContext<SettingsCacheStore | null>(null);

export function SettingsCacheProvider({ children }: { children: ReactNode }) {
	const store = useMemo(createStore, []);
	return <SettingsCacheContext.Provider value={store}>{children}</SettingsCacheContext.Provider>;
}

export function useSettingsCache(): SettingsCacheStore {
	const store = useContext(SettingsCacheContext);
	if (store === null) throw new Error("SettingsCacheProvider is missing");
	return store;
}

export interface SettingsResource<T> {
	data: T | null;
	setData: (value: T) => void;
	loading: boolean;
	error: string | null;
	refresh: (initial?: boolean) => Promise<void>;
	currentGeneration: () => number;
	isCurrent: (generation: number) => boolean;
}

export function useSettingsResource<T>(key: string, load: () => Promise<T>): SettingsResource<T> {
	const store = useSettingsCache();
	const loadRef = useRef(load);
	loadRef.current = load;
	const generationRef = useRef(0);
	const [, force] = useReducer((value: number) => value + 1, 0);
	const snapshot = store.snapshot<T>(key);

	useEffect(
		() =>
			store.subscribe(key, () => {
				force();
			}),
		[store, key],
	);

	useEffect(() => {
		generationRef.current += 1;
		void store.ensure(key, () => loadRef.current());
		return () => {
			generationRef.current += 1;
		};
	}, [store, key]);

	const refresh = useCallback(
		async (initial = false): Promise<void> => {
			void initial;
			await store.refresh(key, () => loadRef.current());
		},
		[store, key],
	);

	const setData = useCallback(
		(value: T): void => {
			store.setData(key, value);
		},
		[store, key],
	);

	return {
		data: snapshot.hasData ? (snapshot.data as T) : null,
		setData,
		loading: snapshot.loading || (!snapshot.hasData && snapshot.error === null),
		error: snapshot.error,
		refresh,
		currentGeneration: () => generationRef.current,
		isCurrent: (generation: number) => generationRef.current === generation,
	};
}
