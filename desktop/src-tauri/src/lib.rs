#[cfg(all(mobile, target_os = "android"))]
mod android_jni;
#[cfg(desktop)]
mod credentials;
#[cfg(desktop)]
mod menu;
mod mobile_lifecycle;
#[cfg(mobile)]
mod mobile_native;
#[cfg(mobile)]
mod mobile_secrets;
#[cfg(mobile)]
mod mobile_share;
mod notifier;
mod secrets;

#[cfg(desktop)]
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use acornd_core::config::{FileConfigStore, CONFIG_FILE_NAME};
use acornd_core::credentials::SecretStore;
use acornd_core::gateway::{Event, SessionInfo, StreamControl, StreamItem};
use acornd_core::mobile::{MobileGatewayList, MobileGatewayStore, MOBILE_GATEWAY_FILE};
#[cfg(mobile)]
use acornd_core::native::BundleReceipt;
use acornd_core::native::{Notifier, RunFinished, RunOutcome, SecretNeeded};
use acornd_core::platform::HostCapabilities;
use acornd_core::shell::{
    GatewayInfo, GatewayService, GatewayState, GatewayStoreView, HandoffPollResult, HandoffStart,
    DEFAULT_WORKSPACE,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(desktop)]
use crate::credentials::{KeyringCredentialStore, KEYCHAIN_SERVICE, SESSION_KEYCHAIN_SERVICE};
use crate::notifier::TauriNotifier;

#[derive(Serialize)]
pub struct ShellSnapshot {
    version: String,
    view: Value,
}

/// Payload of the `gateway-event` Tauri event.
///
/// `kind` is `state`, `frame`, `ping`, `error` or `closed`. `data` is the parsed JSON value
/// for `state`/`frame`/`ping` (or a string when the SSE payload is not JSON), the error
/// sentence for `error`, and `null` for `closed`.
#[derive(Clone, Serialize)]
struct GatewayEvent {
    kind: &'static str,
    workspace: String,
    conversation: String,
    data: Value,
}

/// Payload of a provider auth frame forwarded on `provider-auth-event`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderAuthEvent {
    kind: &'static str,
    workspace: String,
    auth_id: String,
    event: Value,
}

/// Payload emitted once when the provider auth stream errors or closes.
#[derive(Clone, Serialize)]
struct ProviderAuthErrorEvent {
    kind: &'static str,
    workspace: String,
    message: String,
}

struct AppState {
    shell: GatewayService,
    secrets: Arc<dyn SecretStore>,
    lifecycle: Arc<mobile_lifecycle::MobileLifecycle>,
    generation: Arc<AtomicU64>,
    stream: Mutex<Option<StreamControl>>,
    auth_generation: Arc<AtomicU64>,
    auth_stream: Mutex<Option<StreamControl>>,
    mobile_home: Mutex<Option<tauri::Url>>,
}

impl AppState {
    fn new(
        shell: GatewayService,
        secrets: Arc<dyn SecretStore>,
        lifecycle: Arc<mobile_lifecycle::MobileLifecycle>,
    ) -> Self {
        Self {
            shell,
            secrets,
            lifecycle,
            generation: Arc::new(AtomicU64::new(0)),
            stream: Mutex::new(None),
            auth_generation: Arc::new(AtomicU64::new(0)),
            auth_stream: Mutex::new(None),
            mobile_home: Mutex::new(None),
        }
    }

    fn lock_mobile_home(&self) -> std::sync::MutexGuard<'_, Option<tauri::Url>> {
        self.mobile_home
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_stream(&self) -> std::sync::MutexGuard<'_, Option<StreamControl>> {
        self.stream
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Reserve a new stream generation and stop the old stream before any new HTTP request.
    fn begin_stream(&self) -> u64 {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let old = self.lock_stream().take();
        if let Some(old) = old {
            old.stop();
        }
        generation
    }

    fn set_stream(&self, generation: u64, control: StreamControl) {
        if self.generation.load(Ordering::SeqCst) != generation {
            control.stop();
            return;
        }
        *self.lock_stream() = Some(control);
    }

    fn cancel_stream(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let old = self.lock_stream().take();
        if let Some(old) = old {
            old.stop();
        }
    }

    fn lock_auth_stream(&self) -> std::sync::MutexGuard<'_, Option<StreamControl>> {
        self.auth_stream
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Reserve a new provider-auth stream generation and stop the old auth stream only. The main
    /// transcript stream has its own slot and is never touched here.
    fn begin_auth_stream(&self) -> u64 {
        let generation = self.auth_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let old = self.lock_auth_stream().take();
        if let Some(old) = old {
            old.stop();
        }
        generation
    }

    fn set_auth_stream(&self, generation: u64, control: StreamControl) {
        if self.auth_generation.load(Ordering::SeqCst) != generation {
            control.stop();
            return;
        }
        *self.lock_auth_stream() = Some(control);
    }

    fn cancel_provider_auth(&self) {
        self.auth_generation.fetch_add(1, Ordering::SeqCst);
        let old = self.lock_auth_stream().take();
        if let Some(old) = old {
            old.stop();
        }
    }
}

// HTTP, Keychain and stream-open commands must not run on the main thread: blocking it freezes
// every window and stalls the workspace status poll. `#[tauri::command(async)]` keeps a sync
// command body on Tauri's non-main task thread while leaving its signature and JS contract intact.
/// Legacy command kept for the shell's compatibility path: returns real state for the default
/// workspace when connected, or an explicit not-connected error. The fixture is never read.
#[tauri::command(async)]
fn snapshot(state: State<'_, AppState>) -> Result<ShellSnapshot, String> {
    let view = state.shell.load_workspace(DEFAULT_WORKSPACE)?;
    Ok(ShellSnapshot {
        version: acornd_core::VERSION.to_string(),
        view,
    })
}

/// Host capability record for the running platform: mobile capabilities on iOS and Android,
/// desktop capabilities everywhere else.
#[tauri::command(async)]
fn platform_capabilities() -> HostCapabilities {
    #[cfg(mobile)]
    {
        acornd_core::platform::mobile_capabilities()
    }
    #[cfg(not(mobile))]
    {
        acornd_core::platform::desktop_capabilities()
    }
}

/// Register the view's lifecycle listener. Mobile emits `lifecycle-event` payloads serialized
/// from core's `LifecycleEvent`; desktop is a no-op so the view can call it on every host.
#[tauri::command(async)]
fn subscribe_lifecycle(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let handle = app.clone();
        acornd_core::native::Lifecycle::listen(
            state.lifecycle.as_ref(),
            Arc::new(move |event| {
                let _ = handle.emit("lifecycle-event", event);
            }),
        );
    }
    #[cfg(not(mobile))]
    let _ = (app, &state);
    Ok(())
}

/// Store one view secret under the store's own key namespace. Values never come back to JS.
#[tauri::command(async)]
fn secret_store_set(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    let key = secrets::secret_store_key(&key)?;
    state.secrets.set(&key, &value)
}

/// Remove one view secret.
#[tauri::command(async)]
fn secret_store_delete(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let key = secrets::secret_store_key(&key)?;
    state.secrets.delete(&key)
}

/// Report whether one view secret exists without returning its value.
#[tauri::command(async)]
fn secret_store_has(state: State<'_, AppState>, key: String) -> Result<bool, String> {
    let key = secrets::secret_store_key(&key)?;
    state.secrets.get(&key).map(|value| value.is_some())
}

fn mobile_gateway_store(app: &AppHandle) -> Result<MobileGatewayStore, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("config dir: {error}"))?;
    Ok(MobileGatewayStore::new(
        config_dir.join(MOBILE_GATEWAY_FILE),
    ))
}

/// The saved gateways, for the bundled page only: a gateway page must not learn the addresses of
/// the others (ADR 0048). `home` is that page's own address, kept so `mobile_gateway_choose` can
/// bring a gateway page back to it.
#[tauri::command(async)]
fn mobile_gateway_list(
    app: AppHandle,
    state: State<'_, AppState>,
    home: tauri::Url,
) -> Result<MobileGatewayList, String> {
    *state.lock_mobile_home() = Some(home);
    mobile_gateway_store(&app)?.load()
}

/// The active gateway's saved name, empty when it has none. This is all a gateway page is told.
#[tauri::command(async)]
fn mobile_gateway_current(app: AppHandle) -> Result<String, String> {
    Ok(mobile_gateway_store(&app)?
        .load()?
        .active_name()
        .to_string())
}

/// Bring the main webview back to the bundled page's gateway list.
#[tauri::command(async)]
fn mobile_gateway_choose(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let mut url = state
        .lock_mobile_home()
        .clone()
        .ok_or_else(|| "mobile: the app page is unknown".to_string())?;
    url.set_fragment(Some("gateways"));
    navigate_main(&app, url)
}

/// Save a gateway, make it the active one and move the main webview to it. The gateway-served
/// page then uses the web bridge; only the bundled page runs the unauthenticated probe_gateway
/// check on mobile, and the remote view never reaches the Rust gateway client.
#[tauri::command(async)]
fn mobile_gateway_set(
    app: AppHandle,
    address: String,
    name: Option<String>,
) -> Result<String, String> {
    let origin = mobile_gateway_store(&app)?.open(&address, name.as_deref().unwrap_or(""))?;
    #[cfg(mobile)]
    {
        let url: tauri::Url = format!("{origin}/")
            .parse()
            .map_err(|error| format!("gateway address: {error}"))?;
        navigate_main(&app, url)?;
    }
    Ok(origin)
}

#[tauri::command(async)]
fn mobile_gateway_update(
    app: AppHandle,
    address: String,
    next: String,
    name: String,
) -> Result<MobileGatewayList, String> {
    mobile_gateway_store(&app)?.update(&address, &next, &name)
}

#[tauri::command(async)]
fn mobile_gateway_forget(app: AppHandle, address: String) -> Result<MobileGatewayList, String> {
    mobile_gateway_store(&app)?.forget(&address)
}

fn navigate_main(app: &AppHandle, url: tauri::Url) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "mobile: main window is missing".to_string())?;
    window
        .navigate(url)
        .map_err(|error| format!("gateway address: {error}"))
}

/// The current saved gateway store view with no network call.
#[tauri::command(async)]
fn gateways_state(state: State<'_, AppState>) -> Result<GatewayStoreView, String> {
    state.shell.gateways_state()
}

/// Verify the install token with the gateway, add or update its saved entry, keep all other
/// saved gateways and tokens, and make it active. Returns the gateway's own sentence on a
/// rejected token or unreachable address without changing any saved state.
#[tauri::command(async)]
fn connect_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    token: String,
    label: Option<String>,
) -> Result<GatewayInfo, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    let info = state.shell.connect(&address, &token, label.as_deref())?;
    if let Ok(store) = state.shell.gateways_state() {
        emit_gateways_changed(&app, &store);
    }
    emit_gateway_changed(&app, Some(info.clone()));
    Ok(info)
}

/// Sign in with email and password, store the returned device session cookie in the fresh
/// keychain slot, add or update the saved gateway, and make it active. A refused login saves
/// nothing and returns the gateway's own sentence.
#[tauri::command(async)]
fn connect_gateway_password(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    email: String,
    password: String,
    label: Option<String>,
) -> Result<GatewayInfo, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    let info = state
        .shell
        .connect_with_password(&address, &email, &password, label.as_deref())?;
    if let Ok(store) = state.shell.gateways_state() {
        emit_gateways_changed(&app, &store);
    }
    emit_gateway_changed(&app, Some(info.clone()));
    Ok(info)
}

/// Start a desktop passkey browser handoff for an install address. Returns the public request
/// id and the gateway URL the view opens in the system browser; nothing is saved until approval.
#[tauri::command(async)]
fn passkey_handoff_begin(
    state: State<'_, AppState>,
    address: String,
    label: Option<String>,
) -> Result<HandoffStart, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    state
        .shell
        .begin_passkey_handoff(&address, label.as_deref())
}

/// Poll one pending browser handoff. Approval exchanges the one-time code once, stores the
/// returned device cookie in the fresh keychain slot and makes the saved gateway active.
#[tauri::command(async)]
fn passkey_handoff_poll(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<HandoffPollResult, String> {
    let result = state.shell.poll_passkey_handoff(&id)?;
    if let HandoffPollResult::Connected { gateway } = &result {
        if let Ok(store) = state.shell.gateways_state() {
            emit_gateways_changed(&app, &store);
        }
        emit_gateway_changed(&app, Some(gateway.clone()));
    }
    Ok(result)
}

/// Stop waiting for a pending browser handoff and ask the gateway to discard it.
#[tauri::command(async)]
fn passkey_handoff_cancel(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.shell.cancel_passkey_handoff(&id)
}

/// Probe the public session document without an active gateway. Fresh installs answer setup true.
/// The blocking client runs on Tokio's blocking pool instead of a runtime worker, where building
/// and dropping its internal runtime would panic and leave the invoke unanswered.
#[tauri::command]
async fn probe_gateway(address: String) -> Result<SessionInfo, String> {
    acornd_core::gateway::probe_session_async(&address)
        .await
        .map_err(|error| error.to_string())
}

/// Claim a fresh install with its setup code, store the session cookie in the keychain, verify
/// it, and make the gateway active. A refused claim returns the gateway's sentence and saves
/// nothing. The cookie never appears in the result or an event.
#[tauri::command(async)]
fn claim_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    code: String,
    email: String,
    name: String,
    password: String,
) -> Result<GatewayInfo, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    let info = state
        .shell
        .claim(&address, &code, &email, &name, &password)?;
    if let Ok(store) = state.shell.gateways_state() {
        emit_gateways_changed(&app, &store);
    }
    emit_gateway_changed(&app, Some(info.clone()));
    Ok(info)
}

/// Restore the active saved gateway from config and keychain, verifying it. Emits connecting
/// then the final store; no saved active gateway emits an empty active store and returns None.
#[tauri::command(async)]
fn restore_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<GatewayInfo>, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    let result = state
        .shell
        .restore_observed(|store| emit_gateways_changed(&app, store));
    match &result {
        Ok(Some(info)) => emit_gateway_changed(&app, Some(info.clone())),
        Ok(None) => emit_gateway_changed(&app, None),
        Err(_) => {}
    }
    result
}

/// Switch the active gateway. Verification failures become offline/unauthorized state and still
/// return the final store; only an unknown id is an error.
#[tauri::command(async)]
fn switch_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<GatewayStoreView, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    state
        .shell
        .switch_gateway_observed(&id, |store| emit_gateways_changed(&app, store))
}

/// Check one saved gateway without changing the active gateway or active client.
#[tauri::command(async)]
fn check_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<GatewayStoreView, String> {
    let store = state.shell.check_gateway(&id)?;
    emit_gateways_changed(&app, &store);
    Ok(store)
}

/// Update a saved gateway's label and/or address. Updating the active address reconnects with its
/// stored token, cancelling the old stream before the reconnect starts.
#[tauri::command(async)]
fn update_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: Option<String>,
    address: Option<String>,
) -> Result<GatewayStoreView, String> {
    let mut canceled = false;
    state
        .shell
        .update_gateway_observed(&id, name.as_deref(), address.as_deref(), |store| {
            if !canceled
                && store.active_id.as_deref() == Some(id.as_str())
                && store.gateways.iter().any(|gateway| {
                    gateway.id.as_str() == id.as_str() && gateway.state == GatewayState::Connecting
                })
            {
                state.cancel_stream();
                state.cancel_provider_auth();
                canceled = true;
            }
            emit_gateways_changed(&app, store);
        })
}

/// Verify and replace one saved gateway's token. Failed verification leaves the old token and
/// runtime state untouched and returns the gateway sentence.
#[tauri::command(async)]
fn replace_token(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    token: String,
) -> Result<GatewayStoreView, String> {
    let store = state.shell.replace_token(&id, &token)?;
    emit_gateways_changed(&app, &store);
    Ok(store)
}

/// Remove one saved gateway and only its keychain token. If it was active, the first remaining
/// gateway becomes active and is verified like a switch.
#[tauri::command(async)]
fn forget_gateway(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<GatewayStoreView, String> {
    let removing_active = state.shell.is_active(&id)?;
    if removing_active {
        state.cancel_stream();
        state.cancel_provider_auth();
    }
    let result = state
        .shell
        .forget_gateway_observed(&id, |store| emit_gateways_changed(&app, store));
    if removing_active {
        emit_gateway_changed(&app, None);
    }
    result
}

/// Sign out of the active gateway: clear its stored credential, mark it unauthorized, and return
/// the signed-out session document. The saved gateway and every other gateway stay in place.
#[tauri::command(async)]
fn sign_out(app: AppHandle, state: State<'_, AppState>) -> Result<SessionInfo, String> {
    state.cancel_stream();
    state.cancel_provider_auth();
    let result = state.shell.sign_out();
    if let Ok(store) = state.shell.gateways_state() {
        emit_gateways_changed(&app, &store);
    }
    result
}

/// Sign in the active saved gateway with an email and password. The returned device session
/// cookie is stored in the fresh session keychain slot and sent as Cookie from now on.
#[tauri::command(async)]
fn sign_in_password(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<SessionInfo, String> {
    let session = state.shell.sign_in_with_password(&email, &password)?;
    emit_gateway_login_changed(&app, &state.shell);
    Ok(session)
}

/// Exchange the install token for a normal desktop device session (break-glass admin login).
/// The install token itself is never stored.
#[tauri::command(async)]
fn sign_in_token(
    app: AppHandle,
    state: State<'_, AppState>,
    secret: String,
) -> Result<SessionInfo, String> {
    let session = state.shell.sign_in_with_token(&secret)?;
    emit_gateway_login_changed(&app, &state.shell);
    Ok(session)
}

/// Redeem an invite or reset link on the active saved gateway and store its fresh session.
#[tauri::command(async)]
fn redeem_link(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
    password: String,
) -> Result<SessionInfo, String> {
    let session = state.shell.redeem_link(&token, &password)?;
    emit_gateway_login_changed(&app, &state.shell);
    Ok(session)
}

/// Step up the active session with its password for a sensitive action.
#[tauri::command(async)]
fn verify_session(state: State<'_, AppState>, password: String) -> Result<SessionInfo, String> {
    state.shell.verify_session(&password)
}

/// Change the signed-in person's own password. Other device sessions stay signed in.
#[tauri::command(async)]
fn change_password(state: State<'_, AppState>, password: String) -> Result<SessionInfo, String> {
    state.shell.change_password(&password)
}

/// List the signed-in person's device sessions with no token hashes.
#[tauri::command(async)]
fn session_devices(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.session_devices()
}

/// Revoke one of the signed-in person's device sessions. Revoking the current session also
/// clears this device's stored session token.
#[tauri::command(async)]
fn revoke_session(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let devices = state.shell.revoke_session(&id)?;
    emit_gateway_login_changed(&app, &state.shell);
    Ok(devices)
}

/// End every session for the signed-in person and clear this device's stored session token.
#[tauri::command(async)]
fn sign_out_all(app: AppHandle, state: State<'_, AppState>) -> Result<SessionInfo, String> {
    let session = state.shell.sign_out_all()?;
    emit_gateway_login_changed(&app, &state.shell);
    Ok(session)
}

/// Create or replace one invited person's invite link.
#[tauri::command(async)]
fn create_invite_link(state: State<'_, AppState>, email: String) -> Result<Value, String> {
    state.shell.create_invite_link(&email)
}

/// Create or replace one active person's reset link.
#[tauri::command(async)]
fn create_reset_link(state: State<'_, AppState>, email: String) -> Result<Value, String> {
    state.shell.create_reset_link(&email)
}

/// End every session belonging to one person.
#[tauri::command(async)]
fn revoke_person_sessions(state: State<'_, AppState>, email: String) -> Result<Value, String> {
    state.shell.revoke_person_sessions(&email)
}

/// Read the install's remote-access state from the active gateway.
#[tauri::command(async)]
fn remote_status(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.remote_status()
}

/// Preview what a pasted Cloudflare token can see, without storing it.
#[tauri::command(async)]
fn remote_preview(state: State<'_, AppState>, token: String) -> Result<Value, String> {
    state.shell.remote_preview(&token)
}

/// Apply a remote hostname and zone with the given Cloudflare token.
#[tauri::command(async)]
fn remote_apply(
    state: State<'_, AppState>,
    hostname: String,
    zone: String,
    token: String,
) -> Result<Value, String> {
    state.shell.remote_apply(&hostname, &zone, &token)
}

/// Turn on the recorded remote tunnel.
#[tauri::command(async)]
fn remote_enable(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.remote_enable()
}

/// Check the recorded remote hostname from outside.
#[tauri::command(async)]
fn remote_check(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.remote_check()
}

/// Read one workspace's state document from the active gateway.
#[tauri::command(async)]
fn load_workspace(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.load_workspace(&workspace)
}

/// List workspaces and engines without waking any workspace.
#[tauri::command(async)]
fn list_workspaces(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.list_workspaces()
}

/// Read one workspace's wake progress without waking it.
#[tauri::command(async)]
fn workspace_status(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.workspace_status(&workspace)
}

/// Read every provider and model in the catalog without allowlist filtering.
#[tauri::command(async)]
fn provider_catalog(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.provider_catalog(&workspace)
}

/// Read the install-wide model allowlist.
#[tauri::command(async)]
fn provider_allowlist(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.provider_allowlist()
}

/// Replace one provider's install-wide model allowlist.
#[tauri::command(async)]
fn set_provider_allowlist(
    state: State<'_, AppState>,
    provider: String,
    models: Vec<String>,
) -> Result<Value, String> {
    state.shell.set_provider_allowlist(&provider, &models)
}

/// Start a provider login flow and return its auth id.
#[tauri::command(async)]
fn start_provider_login(
    state: State<'_, AppState>,
    workspace: String,
    provider_id: String,
    auth_type: String,
) -> Result<String, String> {
    state
        .shell
        .start_provider_login(&workspace, &provider_id, &auth_type)
}

/// Forget one provider's stored credential.
#[tauri::command(async)]
fn provider_logout(
    state: State<'_, AppState>,
    workspace: String,
    provider_id: String,
) -> Result<Value, String> {
    state.shell.provider_logout(&workspace, &provider_id)
}

/// Refresh provider authentication and model catalogs.
#[tauri::command(async)]
fn refresh_providers(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.refresh_providers(&workspace)
}

/// Answer one provider login prompt.
#[tauri::command(async)]
fn answer_provider_auth(
    state: State<'_, AppState>,
    workspace: String,
    auth_id: String,
    prompt_id: String,
    value: String,
    cancelled: bool,
) -> Result<Value, String> {
    state
        .shell
        .answer_provider_auth(&workspace, &auth_id, &prompt_id, &value, cancelled)
}

/// Cancel a running provider login flow.
#[tauri::command(async)]
fn cancel_provider_auth(
    state: State<'_, AppState>,
    workspace: String,
    auth_id: String,
) -> Result<Value, String> {
    state.shell.cancel_provider_auth(&workspace, &auth_id)
}

/// Set the install-wide default model.
#[tauri::command(async)]
fn set_install_default_model(
    state: State<'_, AppState>,
    provider: String,
    model_id: String,
) -> Result<Value, String> {
    state.shell.set_install_default_model(&provider, &model_id)
}

/// Set the install-wide default thinking level.
#[tauri::command(async)]
fn set_install_default_thinking(
    state: State<'_, AppState>,
    level: String,
) -> Result<Value, String> {
    state.shell.set_install_default_thinking(&level)
}

/// Set the install-wide default agent definition.
#[tauri::command(async)]
fn set_install_default_agent(
    state: State<'_, AppState>,
    definition: String,
) -> Result<Value, String> {
    state.shell.set_install_default_agent(&definition)
}

/// Create and select a new conversation in a workspace.
#[tauri::command(async)]
fn create_conversation(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.create_conversation(&workspace)
}

/// Select one conversation in a workspace.
#[tauri::command(async)]
fn select_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
) -> Result<Value, String> {
    state.shell.select_conversation(&workspace, &conversation)
}

/// Send a message to a conversation with its busy policy and attachment ids.
#[tauri::command(async)]
fn send_message(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    text: String,
    when_busy: Option<String>,
    attachments: Option<Vec<String>>,
) -> Result<Value, String> {
    state.shell.send_message(
        &workspace,
        &conversation,
        &text,
        when_busy.as_deref(),
        attachments.as_deref().unwrap_or(&[]),
    )
}

/// Stage one file for a later message.
#[tauri::command(async)]
fn upload_attachment(
    state: State<'_, AppState>,
    workspace: String,
    name: String,
    mime: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    state
        .shell
        .upload_attachment(&workspace, &name, &mime, &bytes)
}

/// Withdraw one queued submission from a conversation's inbox.
#[tauri::command(async)]
fn withdraw_submission(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    submission_id: String,
) -> Result<Value, String> {
    state
        .shell
        .withdraw_submission(&workspace, &conversation, &submission_id)
}

/// Abort a conversation's running turn.
#[tauri::command(async)]
fn abort_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
) -> Result<Value, String> {
    state.shell.abort_conversation(&workspace, &conversation)
}

/// Rename a conversation in the active workspace.
#[tauri::command(async)]
fn rename_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    title: String,
) -> Result<Value, String> {
    state
        .shell
        .rename_conversation(&workspace, &conversation, &title)
}

/// Show or hide a conversation in the active workspace.
#[tauri::command(async)]
fn hide_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    hidden: bool,
) -> Result<Value, String> {
    state
        .shell
        .hide_conversation(&workspace, &conversation, hidden)
}

/// Fork a conversation at one entry.
#[tauri::command(async)]
fn fork_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    at: String,
) -> Result<Value, String> {
    state
        .shell
        .fork_conversation(&workspace, &conversation, &at)
}

/// Compact a conversation.
#[tauri::command(async)]
fn compact_conversation(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
) -> Result<Value, String> {
    state.shell.compact_conversation(&workspace, &conversation)
}

/// Preview compacting a conversation without applying it.
#[tauri::command(async)]
fn compact_preview(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
) -> Result<Value, String> {
    state.shell.compact_preview(&workspace, &conversation)
}

/// Save or clear a conversation's draft.
#[tauri::command(async)]
fn save_draft(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    text: String,
    attachments: Vec<Value>,
) -> Result<Value, String> {
    state
        .shell
        .save_draft(&workspace, &conversation, &text, attachments)
}

/// Read the workspace's slash-command catalog.
#[tauri::command(async)]
fn fetch_commands(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.fetch_commands(&workspace)
}

/// Answer one waiting secret request with the card's payload unchanged.
#[tauri::command(async)]
fn answer_secret_request(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    request_id: String,
    input: Value,
) -> Result<Value, String> {
    state
        .shell
        .answer_secret_request(&workspace, &conversation, &request_id, input)
}

/// Cancel one waiting secret request.
#[tauri::command(async)]
fn cancel_secret_request(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    request_id: String,
) -> Result<Value, String> {
    state
        .shell
        .cancel_secret_request(&workspace, &conversation, &request_id)
}

/// Set per-conversation agent pins. Omitted fields arrive as None and leave the pin alone.
#[tauri::command(async)]
fn set_conversation_agent(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    provider: Option<String>,
    model_id: Option<String>,
    thinking_level: Option<String>,
    definition: Option<String>,
) -> Result<Value, String> {
    state.shell.set_conversation_agent(
        &workspace,
        &conversation,
        provider,
        model_id,
        thinking_level,
        definition,
    )
}

/// Read one page of conversation entries from the active gateway.
#[tauri::command(async)]
fn load_entries(
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    before: Option<String>,
    limit: usize,
) -> Result<Value, String> {
    state
        .shell
        .load_entries(&workspace, &conversation, before.as_deref(), limit)
}

/// Create a workspace and return the updated listing.
#[tauri::command(async)]
fn create_workspace(state: State<'_, AppState>, body: Value) -> Result<Value, String> {
    state.shell.create_workspace(body)
}

/// Apply a partial workspace update and return the updated listing.
#[tauri::command(async)]
fn update_workspace(
    state: State<'_, AppState>,
    workspace: String,
    patch: Value,
) -> Result<Value, String> {
    state.shell.update_workspace(&workspace, patch)
}

/// Remove a workspace and return the updated listing.
#[tauri::command(async)]
fn remove_workspace(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.remove_workspace(&workspace)
}

/// Invite a person from the book into a workspace.
#[tauri::command(async)]
fn add_workspace_member(
    state: State<'_, AppState>,
    workspace: String,
    email: String,
) -> Result<Value, String> {
    state.shell.add_workspace_member(&workspace, &email)
}

/// Remove a member from a workspace.
#[tauri::command(async)]
fn remove_workspace_member(
    state: State<'_, AppState>,
    workspace: String,
    email: String,
) -> Result<Value, String> {
    state.shell.remove_workspace_member(&workspace, &email)
}

/// Read what a workspace support bundle would contain.
#[tauri::command(async)]
fn workspace_support_preview(
    state: State<'_, AppState>,
    workspace: String,
) -> Result<Value, String> {
    state.shell.workspace_support_preview(&workspace)
}

/// Download a workspace support bundle. Desktop writes it into the user's Downloads folder
/// without overwriting an existing file and returns the absolute path. Mobile fetches the
/// bundle through the webview's cookie session (not the Rust gateway client), then passes the
/// bytes here to hand them to the OS share sheet and returns core's receipt shape.
#[tauri::command(async)]
fn download_workspace_support(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace: String,
    filename: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<Value, String> {
    #[cfg(desktop)]
    {
        let _ = (filename, bytes);
        let bundle = state.shell.download_workspace_support(&workspace)?;
        let dir = match app.path().download_dir() {
            Ok(dir) => dir,
            Err(_) => app
                .path()
                .home_dir()
                .map(|home| home.join("Downloads"))
                .map_err(|error| format!("downloads: {error}"))?,
        };
        std::fs::create_dir_all(&dir).map_err(|error| format!("downloads: {error}"))?;
        let dir = std::fs::canonicalize(&dir).map_err(|error| format!("downloads: {error}"))?;
        let path = available_download_path(&dir, &bundle.filename);
        std::fs::write(&path, &bundle.bytes).map_err(|error| format!("downloads: {error}"))?;
        Ok(serde_json::json!({
            "path": path.to_string_lossy().into_owned()
        }))
    }
    #[cfg(mobile)]
    {
        let _ = (workspace, &state);
        let filename =
            filename.ok_or_else(|| "share sheet: bundle filename is required".to_string())?;
        let bytes = bytes.ok_or_else(|| "share sheet: bundle bytes are required".to_string())?;
        let sink = mobile_share::ShareSheetSink::new(&app)?;
        let receipt = acornd_core::native::SupportBundleSink::deliver(&sink, &filename, &bytes)?;
        Ok(bundle_receipt_json(&receipt))
    }
}

#[cfg(mobile)]
fn bundle_receipt_json(receipt: &BundleReceipt) -> Value {
    match receipt {
        BundleReceipt::Shared => serde_json::json!({ "kind": "shared" }),
        BundleReceipt::Saved { path } => serde_json::json!({ "path": path }),
    }
}

/// Read the cross-workspace runs table.
#[tauri::command(async)]
fn list_runs(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.list_runs()
}

/// Set one workspace's default model.
#[tauri::command(async)]
fn set_workspace_default_model(
    state: State<'_, AppState>,
    workspace: String,
    provider: String,
    model_id: String,
) -> Result<Value, String> {
    state
        .shell
        .set_workspace_default_model(&workspace, &provider, &model_id)
}

/// Set one workspace's default thinking level.
#[tauri::command(async)]
fn set_workspace_default_thinking(
    state: State<'_, AppState>,
    workspace: String,
    level: String,
) -> Result<Value, String> {
    state
        .shell
        .set_workspace_default_thinking(&workspace, &level)
}

/// Set one workspace's default agent definition.
#[tauri::command(async)]
fn set_workspace_default_agent(
    state: State<'_, AppState>,
    workspace: String,
    definition: String,
) -> Result<Value, String> {
    state
        .shell
        .set_workspace_default_agent(&workspace, &definition)
}

/// Read the workspace's agents trace.
#[tauri::command(async)]
fn workspace_agents(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.workspace_agents(&workspace)
}

/// Ask the worker to reload agents, skills, commands and rules.
#[tauri::command(async)]
fn reload_agents(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.reload_agents(&workspace)
}

/// Read the workspace's secrets view.
#[tauri::command(async)]
fn list_secrets(state: State<'_, AppState>, workspace: String) -> Result<Value, String> {
    state.shell.list_secrets(&workspace)
}

/// Save or update a secret at the requested scope.
#[tauri::command(async)]
fn put_secret(
    state: State<'_, AppState>,
    workspace: String,
    scope: String,
    body: Value,
) -> Result<Value, String> {
    state.shell.put_secret(&workspace, &scope, body)
}

/// Change only the value of an existing secret.
#[tauri::command(async)]
fn rotate_secret(
    state: State<'_, AppState>,
    workspace: String,
    scope: String,
    name: String,
    value: String,
) -> Result<Value, String> {
    state.shell.rotate_secret(&workspace, &scope, &name, &value)
}

/// Delete one secret at the requested scope.
#[tauri::command(async)]
fn delete_secret(
    state: State<'_, AppState>,
    workspace: String,
    scope: String,
    name: String,
) -> Result<Value, String> {
    state.shell.delete_secret(&workspace, &scope, &name)
}

/// Read the book of people.
#[tauri::command(async)]
fn list_people(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.list_people()
}

/// Add a person to the book.
#[tauri::command(async)]
fn add_person(state: State<'_, AppState>, body: Value) -> Result<Value, String> {
    state.shell.add_person(body)
}

/// Revoke a person's access.
#[tauri::command(async)]
fn revoke_person(state: State<'_, AppState>, email: String) -> Result<Value, String> {
    state.shell.revoke_person(&email)
}

/// Restore a revoked person's access.
#[tauri::command(async)]
fn restore_person(state: State<'_, AppState>, email: String) -> Result<Value, String> {
    state.shell.restore_person(&email)
}

/// Replace the model allowlist for one person.
#[tauri::command(async)]
fn set_person_models(
    state: State<'_, AppState>,
    email: String,
    models: Vec<String>,
) -> Result<Value, String> {
    state.shell.set_person_models(&email, &models)
}

/// Allow or refuse a person making their own rooms.
#[tauri::command(async)]
fn set_person_can_create(
    state: State<'_, AppState>,
    email: String,
    can_create: bool,
) -> Result<Value, String> {
    state.shell.set_person_can_create(&email, can_create)
}

/// Read the gateway update status document.
#[tauri::command(async)]
fn update_status(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.update_status()
}

/// Read the newest gateway releases, optionally including pre-releases.
#[tauri::command(async)]
fn update_releases(
    state: State<'_, AppState>,
    include_prerelease: bool,
    limit: usize,
) -> Result<Value, String> {
    state.shell.update_releases(include_prerelease, limit)
}

/// Read one gateway release by its tag.
#[tauri::command(async)]
fn update_release(state: State<'_, AppState>, tag: String) -> Result<Value, String> {
    state.shell.update_release(&tag)
}

/// Read release notes for several tags in one request.
#[tauri::command(async)]
fn update_notes(state: State<'_, AppState>, tags: Vec<String>) -> Result<Value, String> {
    state.shell.update_notes(&tags)
}

/// Force the gateway to check for a newer release now.
#[tauri::command(async)]
fn check_update(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.check_update()
}

/// Start installing a release. Omitted options are left out of the request body.
#[tauri::command(async)]
fn apply_update(
    state: State<'_, AppState>,
    tag: Option<String>,
    drain: Option<String>,
    // Tauri camel-cases `clean_vms` to `cleanVms`; `clean_v_ms` matches the JS key `cleanVMs`.
    clean_v_ms: Option<bool>,
) -> Result<Value, String> {
    state.shell.apply_update(tag, drain, clean_v_ms)
}

/// Replace the running process with the swapped binary.
#[tauri::command(async)]
fn restart_update(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.restart_update()
}

/// Roll back to the last good build.
#[tauri::command(async)]
fn rollback_update(state: State<'_, AppState>) -> Result<Value, String> {
    state.shell.rollback_update()
}

/// Change the update channel and/or automatic check setting.
#[tauri::command(async)]
fn set_update_settings(
    state: State<'_, AppState>,
    channel: Option<String>,
    auto_check: Option<bool>,
) -> Result<Value, String> {
    state.shell.set_update_settings(channel, auto_check)
}

/// Open a background SSE subscription on the active gateway. Each event is emitted as the
/// `gateway-event` Tauri event; a new subscription or `stop_stream` cancels the old one.
#[tauri::command(async)]
fn subscribe(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace: String,
    conversation: String,
    lazy: bool,
) -> Result<(), String> {
    let workspace = if workspace.trim().is_empty() {
        DEFAULT_WORKSPACE.to_string()
    } else {
        workspace
    };
    let generation = state.begin_stream();
    let client = state.shell.stream_client()?;
    let stream = client
        .open_stream(&workspace, &conversation, lazy)
        .map_err(|error| error.to_string())?;
    let control = stream.control();
    state.set_stream(generation, control.clone());

    let thread_control = control;
    let generation_flag = state.generation.clone();
    let app_handle = app;
    let workspace_payload = workspace;
    let conversation_payload = conversation;
    thread::spawn(move || loop {
        if !is_current(&thread_control, &generation_flag, generation) {
            break;
        }
        match stream.next_timeout(Duration::from_millis(250)) {
            Ok(StreamItem::Event(event)) => {
                let Some(kind) = event_kind(&event) else {
                    continue;
                };
                if !is_current(&thread_control, &generation_flag, generation) {
                    break;
                }
                emit_gateway_event(
                    &app_handle,
                    kind,
                    &workspace_payload,
                    &conversation_payload,
                    event_data(&event),
                );
            }
            Ok(StreamItem::Error(message)) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    emit_gateway_event(
                        &app_handle,
                        "error",
                        &workspace_payload,
                        &conversation_payload,
                        Value::String(message),
                    );
                    emit_gateway_event(
                        &app_handle,
                        "closed",
                        &workspace_payload,
                        &conversation_payload,
                        Value::Null,
                    );
                }
                break;
            }
            Ok(StreamItem::Closed) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    emit_gateway_event(
                        &app_handle,
                        "closed",
                        &workspace_payload,
                        &conversation_payload,
                        Value::Null,
                    );
                }
                break;
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    emit_gateway_event(
                        &app_handle,
                        "closed",
                        &workspace_payload,
                        &conversation_payload,
                        Value::Null,
                    );
                }
                break;
            }
        }
    });
    Ok(())
}

/// Stop the active SSE subscription and invalidate any events still queued for the view.
#[tauri::command]
fn stop_stream(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_stream();
    Ok(())
}

/// Open a dedicated provider-auth SSE stream for a workspace on the active gateway. It has its
/// own cancellation slot, so it never shares or cancels the main transcript stream.
#[tauri::command(async)]
fn subscribe_provider_auth(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace: String,
) -> Result<(), String> {
    let workspace = if workspace.trim().is_empty() {
        DEFAULT_WORKSPACE.to_string()
    } else {
        workspace
    };
    let generation = state.begin_auth_stream();
    let client = state.shell.stream_client()?;
    let stream = client
        .open_stream(&workspace, "", false)
        .map_err(|error| error.to_string())?;
    let control = stream.control();
    state.set_auth_stream(generation, control.clone());

    let thread_control = control;
    let generation_flag = state.auth_generation.clone();
    let app_handle = app;
    let workspace_payload = workspace;
    thread::spawn(move || loop {
        if !is_current(&thread_control, &generation_flag, generation) {
            break;
        }
        match stream.next_timeout(Duration::from_millis(250)) {
            Ok(StreamItem::Event(event)) => {
                let Ok(frame) = serde_json::from_str::<Value>(&event.data) else {
                    continue;
                };
                if frame.get("type").and_then(Value::as_str) != Some("auth") {
                    continue;
                }
                let Some(auth_id) = frame.get("authId").and_then(Value::as_str) else {
                    continue;
                };
                if !is_current(&thread_control, &generation_flag, generation) {
                    break;
                }
                let payload = ProviderAuthEvent {
                    kind: "auth",
                    workspace: workspace_payload.clone(),
                    auth_id: auth_id.to_string(),
                    event: frame.get("event").cloned().unwrap_or(Value::Null),
                };
                let _ = app_handle.emit("provider-auth-event", payload);
            }
            Ok(StreamItem::Error(message)) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    let _ = app_handle.emit(
                        "provider-auth-event",
                        ProviderAuthErrorEvent {
                            kind: "error",
                            workspace: workspace_payload.clone(),
                            message,
                        },
                    );
                }
                break;
            }
            Ok(StreamItem::Closed) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    let _ = app_handle.emit(
                        "provider-auth-event",
                        ProviderAuthErrorEvent {
                            kind: "error",
                            workspace: workspace_payload.clone(),
                            message: "provider auth stream closed".to_string(),
                        },
                    );
                }
                break;
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                if is_current(&thread_control, &generation_flag, generation) {
                    let _ = app_handle.emit(
                        "provider-auth-event",
                        ProviderAuthErrorEvent {
                            kind: "error",
                            workspace: workspace_payload.clone(),
                            message: "provider auth stream closed".to_string(),
                        },
                    );
                }
                break;
            }
        }
    });
    Ok(())
}

/// Stop only the provider-auth stream; the main transcript stream is left untouched.
#[tauri::command]
fn stop_provider_auth(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_provider_auth();
    Ok(())
}

/// Open an http(s) URL with the OS default handler without blocking the command thread.
#[tauri::command(async)]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("only http and https links can be opened".to_string());
    }
    #[cfg(mobile)]
    {
        let url = url.to_string();
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let _ = sender.send(spawn_open_url(&url));
        })
        .map_err(|error| error.to_string())?;
        receiver
            .recv()
            .map_err(|_| "opening links: no answer from the main thread".to_string())?
    }
    #[cfg(not(mobile))]
    {
        let _ = &app;
        spawn_open_url(url)
    }
}

#[cfg(target_os = "macos")]
fn spawn_open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
fn spawn_open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", ""])
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(all(
    unix,
    not(target_os = "macos"),
    not(target_os = "ios"),
    not(target_os = "android")
))]
fn spawn_open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
fn spawn_open_url(url: &str) -> Result<(), String> {
    crate::android_jni::open_url(url)
}

#[cfg(target_os = "ios")]
fn spawn_open_url(url: &str) -> Result<(), String> {
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSString, NSURL};
    use objc2_ui_kit::UIApplication;

    let mtm = MainThreadMarker::new()
        .ok_or_else(|| "opening links: must run on the main thread".to_string())?;
    let text = NSString::from_str(url);
    let target =
        NSURL::URLWithString(&text).ok_or_else(|| "opening links: url is not valid".to_string())?;
    let application = UIApplication::sharedApplication(mtm);
    if application.openURL(&target) {
        Ok(())
    } else {
        Err("opening links: no app can open this url".to_string())
    }
}

/// Pick the first free filename in `dir`, adding `-2`, `-3` and so on before the extension.
#[cfg(desktop)]
fn available_download_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, extension) = download_name_parts(filename);
    let mut suffix = 2;
    loop {
        let candidate = dir.join(format!("{stem}-{suffix}{extension}"));
        if !candidate.exists() {
            return candidate;
        }
        suffix += 1;
    }
}

#[cfg(desktop)]
fn download_name_parts(filename: &str) -> (&str, &str) {
    if let Some(stem) = filename.strip_suffix(".tar.gz") {
        return (stem, ".tar.gz");
    }
    match filename.rfind('.') {
        Some(index) if index > 0 => (&filename[..index], &filename[index..]),
        _ => (filename, ""),
    }
}

fn event_kind(event: &Event) -> Option<&'static str> {
    match event.name.as_str() {
        "state" => Some("state"),
        "frame" => Some("frame"),
        "ping" => Some("ping"),
        _ => None,
    }
}

fn event_data(event: &Event) -> Value {
    serde_json::from_str(&event.data).unwrap_or_else(|_| Value::String(event.data.clone()))
}

fn is_current(control: &StreamControl, generation: &Arc<AtomicU64>, expected: u64) -> bool {
    !control.is_stopped() && generation.load(Ordering::SeqCst) == expected
}

fn emit_gateway_event(
    app: &AppHandle,
    kind: &'static str,
    workspace: &str,
    conversation: &str,
    data: Value,
) {
    let _ = app.emit(
        "gateway-event",
        GatewayEvent {
            kind,
            workspace: workspace.to_string(),
            conversation: conversation.to_string(),
            data,
        },
    );
}

/// Broadcast the saved gateway store to every window.
fn emit_gateways_changed(app: &AppHandle, store: &GatewayStoreView) {
    let _ = app.emit("gateways-changed", store.clone());
}

/// Legacy single-gateway event kept where it does not conflict with `gateways-changed`. `None`
/// serializes as JSON null.
fn emit_gateway_changed(app: &AppHandle, info: Option<GatewayInfo>) {
    let _ = app.emit("gateway-changed", info);
}

/// Broadcast both gateway views after a login, sign-out or device revoke changes the active row.
fn emit_gateway_login_changed(app: &AppHandle, shell: &GatewayService) {
    if let Ok(store) = shell.gateways_state() {
        emit_gateways_changed(app, &store);
        let info = store
            .active_id
            .as_deref()
            .and_then(|id| store.gateways.iter().find(|gateway| gateway.id == id))
            .map(|gateway| GatewayInfo {
                id: gateway.id.clone(),
                name: gateway.name.clone(),
                address: gateway.address.clone(),
                email: gateway.email.clone().unwrap_or_default(),
                setup: false,
            });
        emit_gateway_changed(app, info);
    }
}

/// Tell every window onboarding is finished so the onboarding window can close and the main
/// view can move to the console.
#[tauri::command]
fn onboarding_done(app: tauri::AppHandle) -> Result<(), String> {
    let _ = app.emit("onboarding-finished", Value::Null);
    Ok(())
}

/// Open (or focus) one of the secondary windows: settings, workspaces, runs.
#[tauri::command]
fn open_window(app: tauri::AppHandle, name: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        menu::open_window(&app, &name)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, name);
        Err("windows open on desktop only".to_string())
    }
}

/// Show the local notification for a run that finished, failed or needs action, built from the
/// run's own fields through core's `Notifier`.
#[tauri::command(async)]
fn notify_run_finished(
    app: AppHandle,
    workspace: String,
    conversation: String,
    session_title: String,
    outcome: RunOutcome,
    duration_seconds: Option<u64>,
) -> Result<(), String> {
    let run = RunFinished {
        workspace,
        conversation,
        session_title,
        outcome,
        duration_seconds,
    };
    TauriNotifier::new(&app).notify_run_finished(&run)
}

/// Show the local notification for a conversation waiting on a secret.
#[tauri::command(async)]
fn notify_secret_needed(
    app: AppHandle,
    workspace: String,
    conversation: String,
    session_title: String,
) -> Result<(), String> {
    TauriNotifier::new(&app).notify_secret_needed(&SecretNeeded {
        workspace,
        conversation,
        session_title,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(mobile)]
    let lifecycle = Arc::new(mobile_lifecycle::MobileLifecycle::new());
    #[cfg(mobile)]
    let setup_lifecycle = lifecycle.clone();
    #[cfg(mobile)]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(mobile_native::plugin(lifecycle.clone()));
    #[cfg(not(mobile))]
    let builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    #[cfg(mobile)]
    let builder = builder.on_window_event(|window, event| {
        if let Some(state) = window.app_handle().try_state::<AppState>() {
            match event {
                tauri::WindowEvent::Suspended => {
                    state.lifecycle.background();
                    state.cancel_stream();
                    state.cancel_provider_auth();
                }
                tauri::WindowEvent::Resumed => state.lifecycle.foreground(),
                _ => {}
            }
        }
    });
    let builder = builder
        .setup(move |app| {
            #[cfg(all(mobile, target_os = "android"))]
            android_jni::init_platform_tls_verifier().map_err(std::io::Error::other)?;
            let config_dir = app
                .path()
                .app_config_dir()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            #[cfg(desktop)]
            let shell = GatewayService::new(
                FileConfigStore::new(config_dir.join(CONFIG_FILE_NAME)),
                KeyringCredentialStore::new(SESSION_KEYCHAIN_SERVICE),
            );
            #[cfg(mobile)]
            let mobile_store =
                mobile_secrets::MobileSecretStore::new(config_dir.join("secrets.json"));
            #[cfg(mobile)]
            let shell = GatewayService::new(
                FileConfigStore::new(config_dir.join(CONFIG_FILE_NAME)),
                acornd_core::credentials::SecretCredentialStore::with_secrets(mobile_store.clone()),
            );
            #[cfg(desktop)]
            let secrets: Arc<dyn SecretStore> =
                Arc::new(secrets::KeyringSecretStore::new(KEYCHAIN_SERVICE));
            #[cfg(mobile)]
            let secrets: Arc<dyn SecretStore> = Arc::new(mobile_store);
            #[cfg(mobile)]
            let lifecycle = setup_lifecycle;
            #[cfg(not(mobile))]
            let lifecycle = Arc::new(mobile_lifecycle::MobileLifecycle::new());
            app.manage(AppState::new(shell, secrets, lifecycle));
            #[cfg(desktop)]
            menu::install(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            platform_capabilities,
            subscribe_lifecycle,
            mobile_gateway_list,
            mobile_gateway_current,
            mobile_gateway_choose,
            mobile_gateway_set,
            mobile_gateway_update,
            mobile_gateway_forget,
            secret_store_set,
            secret_store_delete,
            secret_store_has,
            gateways_state,
            probe_gateway,
            claim_gateway,
            connect_gateway,
            connect_gateway_password,
            passkey_handoff_begin,
            passkey_handoff_poll,
            passkey_handoff_cancel,
            restore_gateway,
            switch_gateway,
            check_gateway,
            update_gateway,
            replace_token,
            forget_gateway,
            sign_out,
            sign_in_password,
            sign_in_token,
            redeem_link,
            verify_session,
            change_password,
            session_devices,
            revoke_session,
            sign_out_all,
            create_invite_link,
            create_reset_link,
            revoke_person_sessions,
            remote_status,
            remote_preview,
            remote_apply,
            remote_enable,
            remote_check,
            load_workspace,
            list_workspaces,
            workspace_status,
            provider_catalog,
            provider_allowlist,
            set_provider_allowlist,
            start_provider_login,
            provider_logout,
            refresh_providers,
            answer_provider_auth,
            cancel_provider_auth,
            set_install_default_model,
            set_install_default_thinking,
            set_install_default_agent,
            create_conversation,
            select_conversation,
            send_message,
            upload_attachment,
            withdraw_submission,
            abort_conversation,
            rename_conversation,
            hide_conversation,
            fork_conversation,
            compact_conversation,
            compact_preview,
            save_draft,
            fetch_commands,
            answer_secret_request,
            cancel_secret_request,
            set_conversation_agent,
            load_entries,
            create_workspace,
            update_workspace,
            remove_workspace,
            add_workspace_member,
            remove_workspace_member,
            workspace_support_preview,
            download_workspace_support,
            list_runs,
            set_workspace_default_model,
            set_workspace_default_thinking,
            set_workspace_default_agent,
            workspace_agents,
            reload_agents,
            list_secrets,
            put_secret,
            rotate_secret,
            delete_secret,
            list_people,
            add_person,
            revoke_person,
            restore_person,
            set_person_models,
            set_person_can_create,
            update_status,
            update_releases,
            update_release,
            update_notes,
            check_update,
            apply_update,
            restart_update,
            rollback_update,
            set_update_settings,
            subscribe,
            subscribe_provider_auth,
            stop_stream,
            stop_provider_auth,
            open_url,
            notify_run_finished,
            notify_secret_needed,
            onboarding_done,
            open_window
        ]);

    #[cfg(desktop)]
    {
        builder
            .run(tauri::generate_context!())
            .expect("error while running acornd");
    }
    #[cfg(mobile)]
    {
        let app = builder
            .build(tauri::generate_context!())
            .expect("error while building acornd");
        let lifecycle = lifecycle.clone();
        app.run(move |_app_handle, event| {
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    lifecycle.deep_link(url.as_str());
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use tauri::utils::url::UrlPattern;

    /// `https://*` covers port 443 only, so a gateway page on another port could call no native
    /// command: no back event, and no way to the app's gateway list.
    #[test]
    fn a_gateway_page_on_any_https_port_may_call_the_mobile_commands() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/mobile.json"))
                .expect("mobile capability");
        let patterns: Vec<UrlPattern> = capability["remote"]["urls"]
            .as_array()
            .expect("remote urls")
            .iter()
            .map(|url| url.as_str().expect("url").parse().expect("pattern"))
            .collect();
        let allowed = |page: &str| {
            let page = page.parse().expect("page url");
            patterns.iter().any(|pattern| pattern.test(&page))
        };
        assert!(allowed("https://acorn.example.ts.net/settings"));
        assert!(allowed("https://lab.example.ts.net:8443/"));
        assert!(!allowed("http://lab.example.ts.net:8443/"));
    }
}
