import { useState } from "react";
import { createPortal } from "react-dom";
import type { ProviderInfo, ProviderModel } from "../bridge";
import { Button } from "../components/primitives";
import {
	allowedModelsFor,
	countAllowedModels,
	formatContextWindow,
	providerConnectLabel,
	providerStatusText,
	toggledModels,
} from "../providerData";
import { PaneLoading } from "../settings/RealPaneShared";
import type { ProviderSettings } from "../useProviderSettings";
import { RealStatusStrips } from "../views/Settings";

function matches(query: string, ...values: string[]): boolean {
	const text = query.trim().toLowerCase();
	return text === "" || values.join(" ").toLowerCase().includes(text);
}

function SearchField({
	value,
	onChange,
	label,
	testId,
}: {
	value: string;
	onChange: (value: string) => void;
	label: string;
	testId: string;
}) {
	return (
		<div className="mmodels-search">
			<input
				className="gw-input"
				type="search"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				placeholder={label}
				aria-label={label}
				data-testid={testId}
			/>
		</div>
	);
}

function ModelRow({
	provider,
	model,
	settings,
}: {
	provider: ProviderInfo;
	model: ProviderModel;
	settings: ProviderSettings;
}) {
	const allowed = allowedModelsFor(settings.allowlist, provider.id).includes(model.id);
	const detail = [
		model.contextWindow === undefined ? "" : formatContextWindow(model.contextWindow),
		(model.thinkingLevels ?? []).join(" · "),
	]
		.filter((part) => part !== "")
		.join("  |  ");
	return (
		<button
			type="button"
			role="switch"
			aria-checked={allowed}
			aria-label={`Allow ${model.name}`}
			className="mrow-link"
			onClick={() =>
				void settings.setAllowlist(
					provider.id,
					toggledModels(provider, settings.allowlist, model.id),
				)
			}
			data-testid={`allow-${provider.id}-${model.id}`}
		>
			<span className="mmodels-main">
				<span className="mmodels-name">{model.name}</span>
				{detail !== "" ? <span className="mmodels-sub">{detail}</span> : null}
			</span>
			<span className={`tgl${allowed ? " on" : ""}`} aria-hidden="true">
				<i />
			</span>
		</button>
	);
}

/** Connect, or Sign out with the same confirm step as the wide pane. */
function ProviderAccess({
	provider,
	settings,
	onConnect,
}: {
	provider: ProviderInfo;
	settings: ProviderSettings;
	onConnect: (provider: ProviderInfo) => void;
}) {
	const [confirm, setConfirm] = useState(false);
	if (!provider.authenticated) {
		if (provider.authTypes.length === 0) return null;
		return (
			<Button
				className="btn-sm primary"
				onClick={() => onConnect(provider)}
				data-testid="provider-connect"
			>
				{providerConnectLabel(provider)}
			</Button>
		);
	}
	if (!confirm) {
		return (
			<Button
				className="btn-sm"
				onClick={() => setConfirm(true)}
				data-testid="provider-sign-out"
			>
				Sign out
			</Button>
		);
	}
	return (
		<>
			<Button
				className="btn-sm"
				onClick={() => {
					setConfirm(false);
					void settings.logoutProvider(provider.id);
				}}
				data-testid="provider-sign-out-confirm"
			>
				Forget key
			</Button>
			<Button
				className="btn-sm"
				onClick={() => setConfirm(false)}
				data-testid="provider-sign-out-cancel"
			>
				Keep
			</Button>
		</>
	);
}

function ProviderScreen({
	provider,
	settings,
	onConnect,
}: {
	provider: ProviderInfo;
	settings: ProviderSettings;
	onConnect: (provider: ProviderInfo) => void;
}) {
	const [query, setQuery] = useState("");
	const allowed = countAllowedModels(provider, settings.allowlist);
	const models = provider.models.filter((model) => matches(query, model.name, model.id));
	return (
		<>
			<div className="mcard">
				<div className="mmodels-access">
					<span className="mmodels-main mmodels-sub">{providerStatusText(provider)}</span>
					<ProviderAccess provider={provider} settings={settings} onConnect={onConnect} />
				</div>
			</div>
			<div className="mmodels-bar">
				<span className="msec-h">
					{allowed} of {provider.models.length} allowed
				</span>
				<Button
					className="btn-sm"
					disabled={allowed === provider.models.length}
					onClick={() =>
						void settings.setAllowlist(
							provider.id,
							provider.models.map((model) => model.id),
						)
					}
					data-testid="allow-all-models"
				>
					Allow all
				</Button>
			</div>
			<SearchField
				value={query}
				onChange={setQuery}
				label="Filter models"
				testId="model-filter"
			/>
			{models.length === 0 ? (
				<div className="empty-pane">No models</div>
			) : (
				<div className="mcard">
					{models.map((model) => (
						<ModelRow
							key={model.id}
							provider={provider}
							model={model}
							settings={settings}
						/>
					))}
				</div>
			)}
		</>
	);
}

function ProviderList({
	settings,
	query,
	onQuery,
	onOpen,
}: {
	settings: ProviderSettings;
	query: string;
	onQuery: (value: string) => void;
	onOpen: (providerId: string) => void;
}) {
	if (settings.providers.length === 0) {
		// With an error on screen the list is unknown, not empty.
		return settings.error === null ? <div className="empty-pane">No providers</div> : null;
	}
	const visible = settings.providers.filter((item) => matches(query, item.name, item.id));
	const groups = [
		{ label: "Connected", items: visible.filter((item) => item.authenticated) },
		{ label: "Not connected", items: visible.filter((item) => !item.authenticated) },
	].filter((group) => group.items.length > 0);
	return (
		<>
			<SearchField
				value={query}
				onChange={onQuery}
				label="Search providers"
				testId="provider-search"
			/>
			{visible.length === 0 ? <div className="empty-pane">No provider matches.</div> : null}
			{groups.map((group) => (
				<div key={group.label}>
					<div className="msec-h">{group.label}</div>
					<div className="mcard">
						{group.items.map((provider) => (
							<button
								type="button"
								key={provider.id}
								className="mrow-link"
								onClick={() => onOpen(provider.id)}
								data-testid={`provider-select-${provider.id}`}
							>
								<span className="mmodels-main">
									<span>{provider.name}</span>
									{provider.authenticated ? (
										<span className="mmodels-sub">
											{providerStatusText(provider)}
										</span>
									) : null}
								</span>
								<span className="val">
									{countAllowedModels(provider, settings.allowlist)} of{" "}
									{provider.models.length}
								</span>
								<span className="chev">›</span>
							</button>
						))}
					</div>
				</div>
			))}
		</>
	);
}

/** Models & providers on compact: the provider list, or one provider when the route names it. */
export function CompactModels({
	settings,
	providerId,
	onOpenProvider,
	onConnect,
	headerSlot,
}: {
	settings: ProviderSettings;
	providerId: string | undefined;
	onOpenProvider: (providerId: string) => void;
	onConnect: (provider: ProviderInfo) => void;
	headerSlot: HTMLElement | null;
}) {
	// Held here so the search is still there after Back from a provider.
	const [providerQuery, setProviderQuery] = useState("");
	const provider = settings.providers.find((item) => item.id === providerId);
	const loading = settings.loading && settings.state === null;
	return (
		<div className="mmodels">
			{headerSlot === null
				? null
				: createPortal(
						<button
							type="button"
							className="micon"
							aria-label="Refresh"
							onClick={() => void settings.refreshProviders()}
							data-testid="providers-refresh"
						>
							↻
						</button>,
						headerSlot,
					)}
			<RealStatusStrips settings={settings} />
			{loading ? (
				<div className="mmodels-loading">
					<PaneLoading testId="settings-loading" />
				</div>
			) : providerId === undefined ? (
				<ProviderList
					settings={settings}
					query={providerQuery}
					onQuery={setProviderQuery}
					onOpen={onOpenProvider}
				/>
			) : provider !== undefined ? (
				<ProviderScreen
					key={provider.id}
					provider={provider}
					settings={settings}
					onConnect={onConnect}
				/>
			) : settings.error === null ? (
				<div className="empty-pane">Provider not found</div>
			) : null}
		</div>
	);
}
