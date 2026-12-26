//! Shell behaviour behind the Tauri commands: saved gateways, switching, checks, session
//! login, workspace reads and streams. Every stored credential is the device session cookie; the
//! install token is exchanged at login and never stored.
//!
//! All I/O here goes through `GatewayService`'s config, credential and gateway clients. The
//! active-client and runtime-state locks are only held to read or replace small in-memory maps;
//! HTTP, config-file and keychain calls happen outside them.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::{ConfigStore, CredentialKind, GatewayConfig, SavedGateway};
use crate::credentials::CredentialStore;
use crate::gateway::{
    self, Client, GatewayError, SessionInfo, SupportBundle, DEFAULT_ENTRY_LIMIT, MAX_ENTRY_LIMIT,
};
use crate::native::{
    BundleReceipt, BytesUploadSource, CancelToken, SupportBundleSink, UploadSource,
};

/// Error returned when a read needs an active gateway and none was connected or restored.
pub const NOT_CONNECTED: &str = "gateway: not connected";
/// Error returned when no address was supplied to connect or update.
pub const NO_ADDRESS: &str = "gateway: no address";
/// The workspace used by the legacy `snapshot` command when the caller names none.
pub const DEFAULT_WORKSPACE: &str = "personal";
/// Bound on simultaneously pending browser handoffs held in memory.
const MAX_PENDING_HANDOFFS: usize = 8;

/// What the view receives from `connect_gateway` and `restore_gateway`. It never includes the
/// install token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayInfo {
    pub id: String,
    pub name: String,
    pub address: String,
    pub email: String,
    pub setup: bool,
}

/// One saved gateway's runtime state as shown in the gateways list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GatewayState {
    Connected,
    Connecting,
    Saved,
    Offline,
    Unauthorized,
}

impl Default for GatewayState {
    fn default() -> Self {
        GatewayState::Saved
    }
}

/// One row of the gateways store view. `email` is omitted until a session has supplied one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayView {
    pub id: String,
    pub name: String,
    pub address: String,
    pub state: GatewayState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

/// The full gateways store snapshot sent to every window on `gateways-changed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStoreView {
    pub gateways: Vec<GatewayView>,
    pub active_id: Option<String>,
}

/// What the view receives when a desktop passkey handoff starts: the public request id, the
/// browser URL to open, and its expiry. The verifier stays inside the shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStart {
    pub id: String,
    pub url: String,
    pub expires_at: String,
}

/// What one poll returns to the view. Pending keeps waiting; cancelled and errors save nothing;
/// connected carries the saved active gateway.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum HandoffPollResult {
    Pending {
        #[serde(rename = "expiresAt")]
        expires_at: String,
    },
    Cancelled,
    Connected {
        gateway: GatewayInfo,
    },
}

#[derive(Debug, Clone)]
struct PendingHandoff {
    address: String,
    name: String,
    verifier: String,
}

#[derive(Debug, Clone, Default)]
struct RuntimeGateway {
    state: GatewayState,
    email: Option<String>,
}

struct ActiveGateway {
    client: Client,
}

/// A failed gateway check with both the sentence to show and the state it puts in the store.
#[derive(Debug)]
struct VerificationFailure {
    message: String,
    state: GatewayState,
}

/// Gateway shell state shared by the Tauri command layer.
pub struct GatewayService {
    config: Box<dyn ConfigStore>,
    credentials: Box<dyn CredentialStore>,
    active: Mutex<Option<ActiveGateway>>,
    runtime: Mutex<HashMap<String, RuntimeGateway>>,
    handoffs: Mutex<HashMap<String, PendingHandoff>>,
}

impl GatewayService {
    pub fn new(
        config: impl ConfigStore + 'static,
        credentials: impl CredentialStore + 'static,
    ) -> Self {
        Self {
            config: Box::new(config),
            credentials: Box::new(credentials),
            active: Mutex::new(None),
            runtime: Mutex::new(HashMap::new()),
            handoffs: Mutex::new(HashMap::new()),
        }
    }

    fn handoff_lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, PendingHandoff>> {
        self.handoffs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn active_lock(&self) -> std::sync::MutexGuard<'_, Option<ActiveGateway>> {
        self.active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn runtime_lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, RuntimeGateway>> {
        self.runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn active_client(&self) -> Result<Client, String> {
        self.active_lock()
            .as_ref()
            .map(|active| active.client.clone())
            .ok_or_else(|| NOT_CONNECTED.to_string())
    }

    /// A client for the active gateway, for the shell to open a stream with. The token stays
    /// inside the client.
    pub fn stream_client(&self) -> Result<Client, String> {
        self.active_client()
    }

    /// Whether `id` is the configured active gateway. Used by the shell to stop the active SSE
    /// stream before replacing or removing it.
    pub fn is_active(&self, id: &str) -> Result<bool, String> {
        let config = self.config.load()?;
        Ok(config.active_id.as_deref() == Some(id))
    }

    /// Build the gateways store snapshot from config and runtime state without any network call.
    pub fn gateways_state(&self) -> Result<GatewayStoreView, String> {
        let config = self.config.load()?;
        Ok(self.store_view_for(&config))
    }

    fn store_view_for(&self, config: &GatewayConfig) -> GatewayStoreView {
        let runtime = self.runtime_lock().clone();
        let active_id = config
            .active_id
            .clone()
            .filter(|id| config.gateways.iter().any(|gateway| &gateway.id == id));
        let gateways = config
            .gateways
            .iter()
            .map(|saved| {
                let entry = runtime.get(&saved.id);
                let mut state = entry
                    .map(|entry| entry.state)
                    .unwrap_or(GatewayState::Saved);
                if active_id.as_deref() != Some(saved.id.as_str())
                    && matches!(state, GatewayState::Connected | GatewayState::Connecting)
                {
                    state = GatewayState::Saved;
                }
                let email = entry
                    .and_then(|entry| entry.email.clone())
                    .filter(|email| !email.is_empty());
                GatewayView {
                    id: saved.id.clone(),
                    name: display_name(saved),
                    address: saved.address.clone(),
                    state,
                    email,
                }
            })
            .collect();
        GatewayStoreView {
            gateways,
            active_id,
        }
    }

    fn set_runtime_state(&self, id: &str, state: GatewayState) {
        let mut runtime = self.runtime_lock();
        runtime.entry(id.to_string()).or_default().state = state;
    }

    fn set_runtime_result(&self, id: &str, state: GatewayState, email: Option<String>) {
        let mut runtime = self.runtime_lock();
        let entry = runtime.entry(id.to_string()).or_default();
        entry.state = state;
        entry.email = email;
    }

    fn remove_runtime(&self, id: &str) {
        self.runtime_lock().remove(id);
    }

    /// Exchange the install token at the gateway's break-glass login route, then verify the
    /// device session it created, save it in the fresh `session:<id>` keychain slot, and make the
    /// gateway active. The install token is never stored. A refused login or unreachable address
    /// returns the gateway's own sentence and changes nothing. A non-empty `label` becomes the
    /// saved name and the device label; otherwise an existing label is kept and a new gateway
    /// derives its label from the address host.
    pub fn connect(
        &self,
        address: &str,
        token: &str,
        label: Option<&str>,
    ) -> Result<GatewayInfo, String> {
        let address = gateway::normalize_address(address);
        if address.is_empty() {
            return Err(NO_ADDRESS.to_string());
        }
        let token = token.trim();
        if token.is_empty() {
            return Err(gateway::NO_TOKEN.to_string());
        }
        self.connect_with_login(&address, label, |address, name| {
            gateway::login_token(address, token, name)
        })
    }

    /// Sign in to an install with email and password, verify the device session cookie, save or
    /// update its saved gateway, and make it active. A refused login or unreachable address
    /// returns the gateway's own sentence and changes nothing.
    pub fn connect_with_password(
        &self,
        address: &str,
        email: &str,
        password: &str,
        label: Option<&str>,
    ) -> Result<GatewayInfo, String> {
        let address = gateway::normalize_address(address);
        if address.is_empty() {
            return Err(NO_ADDRESS.to_string());
        }
        let email = email.trim();
        self.connect_with_login(&address, label, |address, name| {
            gateway::login_password(address, email, password, name)
        })
    }

    fn connect_with_login<F>(
        &self,
        address: &str,
        label: Option<&str>,
        login: F,
    ) -> Result<GatewayInfo, String>
    where
        F: FnOnce(&str, &str) -> Result<gateway::SessionLogin, GatewayError>,
    {
        let config = self.config.load()?;
        let name = gateway_name(&config, address, label);
        let login = login(address, &name).map_err(|error| error.to_string())?;
        self.finish_connect_login(address, &name, login)
    }

    /// Verify a fresh login cookie, store it in the fresh keychain slot, save or update the
    /// gateway at this address and make it active. Used by password, token and handoff logins.
    fn finish_connect_login(
        &self,
        address: &str,
        name: &str,
        login: gateway::SessionLogin,
    ) -> Result<GatewayInfo, String> {
        let mut config = self.config.load()?;
        let existing_index = config
            .gateways
            .iter()
            .position(|gateway| gateway.address == address);
        let id = existing_index
            .map(|index| config.gateways[index].id.clone())
            .unwrap_or_else(|| unique_id(&config, name));

        let client = Client::with_cookie(address, &login.cookie);
        let session = verified_session(&client).map_err(|error| error.to_string())?;
        let previous_token = self.credentials.get_token(&id)?;

        self.credentials.set_token(&id, &login.cookie)?;
        let saved = SavedGateway {
            id: id.clone(),
            label: Some(name.to_string()),
            address: address.to_string(),
            credential: CredentialKind::Cookie,
        };
        match existing_index {
            Some(index) => config.gateways[index] = saved,
            None => config.gateways.push(saved),
        }
        let old_active = config.active_id.clone();
        config.active_id = Some(id.clone());
        if let Err(error) = self.config.save(&config) {
            match previous_token {
                Some(old) => {
                    let _ = self.credentials.set_token(&id, &old);
                }
                None => {
                    let _ = self.credentials.delete_token(&id);
                }
            }
            return Err(error);
        }

        let email = session_email(&session);
        {
            let mut runtime = self.runtime_lock();
            deactivate_old_active(&mut runtime, old_active.as_deref(), Some(&id));
            let entry = runtime.entry(id.clone()).or_default();
            entry.state = GatewayState::Connected;
            entry.email = email;
        }
        *self.active_lock() = Some(ActiveGateway { client });
        Ok(info_from_session(
            id,
            name.to_string(),
            address.to_string(),
            &session,
        ))
    }

    /// Start a browser handoff for the desktop app: hold a fresh verifier locally, send only its
    /// hash to the gateway, and return the gateway's own browser URL to open. Nothing is saved
    /// until the browser approves and the code is redeemed on a later poll.
    pub fn begin_passkey_handoff(
        &self,
        address: &str,
        label: Option<&str>,
    ) -> Result<HandoffStart, String> {
        let address = gateway::normalize_address(address);
        if address.is_empty() {
            return Err(NO_ADDRESS.to_string());
        }
        let config = self.config.load()?;
        let name = gateway_name(&config, &address, label);
        let verifier = gateway::new_handoff_verifier().map_err(|error| error.to_string())?;
        let created = gateway::begin_handoff(&address, &gateway::handoff_hash(&verifier), &name)
            .map_err(|error| error.to_string())?;
        let url = gateway::handoff_url(&address, &created).map_err(|error| error.to_string())?;
        {
            let mut pending = self.handoff_lock();
            if pending.len() >= MAX_PENDING_HANDOFFS {
                return Err(
                    "gateway: too many desktop sign-ins are waiting: finish or cancel one first"
                        .to_string(),
                );
            }
            pending.insert(
                created.request_id.clone(),
                PendingHandoff {
                    address,
                    name,
                    verifier,
                },
            );
        }
        Ok(HandoffStart {
            id: created.request_id,
            url,
            expires_at: created.expires_at,
        })
    }

    /// Poll one pending browser handoff. Approval redeems the one-time code once and saves the
    /// resulting session cookie exactly like a password login; refusal, cancellation or expiry
    /// returns a plain sentence and saves nothing.
    pub fn poll_passkey_handoff(&self, id: &str) -> Result<HandoffPollResult, String> {
        let pending = self
            .handoff_lock()
            .get(id)
            .cloned()
            .ok_or_else(|| "gateway: no desktop sign-in is waiting".to_string())?;
        let answer = match gateway::poll_handoff(&pending.address, id, &pending.verifier) {
            Ok(answer) => answer,
            Err(error) => {
                self.handoff_lock().remove(id);
                return Err(error.to_string());
            }
        };
        match answer {
            gateway::HandoffPoll::Pending { expires_at } => {
                Ok(HandoffPollResult::Pending { expires_at })
            }
            gateway::HandoffPoll::Cancelled => {
                self.handoff_lock().remove(id);
                Ok(HandoffPollResult::Cancelled)
            }
            gateway::HandoffPoll::Approved { code, .. } => {
                let login =
                    match gateway::redeem_handoff(&pending.address, id, &code, &pending.verifier) {
                        Ok(login) => login,
                        Err(error) => {
                            self.handoff_lock().remove(id);
                            return Err(error.to_string());
                        }
                    };
                self.handoff_lock().remove(id);
                let gateway = self.finish_connect_login(&pending.address, &pending.name, login)?;
                Ok(HandoffPollResult::Connected { gateway })
            }
        }
    }

    /// Stop waiting for a pending handoff and ask the gateway to discard it. The request also
    /// expires on its own, so an unreachable gateway does not trap the desktop.
    pub fn cancel_passkey_handoff(&self, id: &str) -> Result<(), String> {
        if let Some(pending) = self.handoff_lock().remove(id) {
            let _ = gateway::cancel_handoff(&pending.address, id, &pending.verifier);
        }
        Ok(())
    }

    /// Sign the active saved gateway in with an email and password. The returned device session
    /// cookie is verified, stored in the fresh keychain slot, and used for every later request.
    pub fn sign_in_with_password(
        &self,
        email: &str,
        password: &str,
    ) -> Result<SessionInfo, String> {
        let config = self.config.load()?;
        let saved = active_saved(&config)
            .cloned()
            .ok_or_else(|| "gateway: no saved gateway to sign in to".to_string())?;
        let label = display_name(&saved);
        let login = gateway::login_password(&saved.address, email, password, &label)
            .map_err(|error| error.to_string())?;
        self.complete_saved_login(&saved, login)
    }

    /// Sign the active saved gateway in with the install token as break-glass admin. The token is
    /// exchanged for a normal device session cookie and is not stored.
    pub fn sign_in_with_token(&self, token: &str) -> Result<SessionInfo, String> {
        let token = token.trim();
        if token.is_empty() {
            return Err(gateway::NO_TOKEN.to_string());
        }
        let config = self.config.load()?;
        let saved = active_saved(&config)
            .cloned()
            .ok_or_else(|| "gateway: no saved gateway to sign in to".to_string())?;
        let label = display_name(&saved);
        let login = gateway::login_token(&saved.address, token, &label)
            .map_err(|error| error.to_string())?;
        self.complete_saved_login(&saved, login)
    }

    /// Redeem an invite or reset link on the active saved gateway and keep its fresh session.
    pub fn redeem_link(&self, token: &str, password: &str) -> Result<SessionInfo, String> {
        let config = self.config.load()?;
        let saved = active_saved(&config)
            .cloned()
            .ok_or_else(|| "gateway: no saved gateway to redeem a link on".to_string())?;
        let label = display_name(&saved);
        let login = gateway::redeem_link(&saved.address, token.trim(), password, &label)
            .map_err(|error| error.to_string())?;
        self.complete_saved_login(&saved, login)
    }

    fn complete_saved_login(
        &self,
        saved: &SavedGateway,
        login: gateway::SessionLogin,
    ) -> Result<SessionInfo, String> {
        let client = Client::with_cookie(&saved.address, &login.cookie);
        let session = verified_session(&client).map_err(|error| error.to_string())?;
        let mut config = self.config.load()?;
        let Some(index) = config
            .gateways
            .iter()
            .position(|gateway| gateway.id == saved.id)
        else {
            return Err(format!("no saved gateway {}", saved.id));
        };
        let previous_token = self.credentials.get_token(&saved.id)?;
        self.credentials.set_token(&saved.id, &login.cookie)?;
        config.gateways[index].credential = CredentialKind::Cookie;
        if let Err(error) = self.config.save(&config) {
            match previous_token {
                Some(old) => {
                    let _ = self.credentials.set_token(&saved.id, &old);
                }
                None => {
                    let _ = self.credentials.delete_token(&saved.id);
                }
            }
            return Err(error);
        }
        let email = session_email(&session);
        self.set_runtime_result(&saved.id, GatewayState::Connected, email);
        *self.active_lock() = Some(ActiveGateway { client });
        Ok(session)
    }

    /// Step up the active session with its password for a sensitive action.
    pub fn verify_session(&self, password: &str) -> Result<SessionInfo, String> {
        let client = self.active_client()?;
        client
            .verify_session(password)
            .map_err(|error| error.to_string())
    }

    /// Change the signed-in person's own password. Other saved devices stay signed in.
    pub fn change_password(&self, password: &str) -> Result<SessionInfo, String> {
        let client = self.active_client()?;
        client
            .change_password(password)
            .map_err(|error| error.to_string())
    }

    /// List the signed-in person's device sessions.
    pub fn session_devices(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.session_devices().map_err(|error| error.to_string())
    }

    /// Revoke one of the signed-in person's device sessions. Revoking the current session clears
    /// the local credential too, so the next request is not sent with an ended token.
    pub fn revoke_session(&self, id: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        let devices = client
            .revoke_session(id)
            .map_err(|error| error.to_string())?;
        let current_gone = devices
            .get("devices")
            .and_then(Value::as_array)
            .is_some_and(|list| {
                !list
                    .iter()
                    .any(|device| device.get("current").and_then(Value::as_bool) == Some(true))
            });
        if current_gone {
            self.clear_active_credential()?;
        }
        Ok(devices)
    }

    /// End every session for the signed-in person and clear this device's stored session token.
    pub fn sign_out_all(&self) -> Result<SessionInfo, String> {
        let remote = match self.active_client() {
            Ok(client) => Some(client.sign_out_all().map_err(|error| error.to_string())),
            Err(_) => None,
        };
        self.clear_active_credential()?;
        let session = match remote {
            Some(Ok(session)) => session,
            Some(Err(error)) => return Err(error),
            None => SessionInfo::default(),
        };
        Ok(SessionInfo {
            setup: session.setup,
            owner: session.owner,
            email: String::new(),
            signed_in: false,
            verified: false,
        })
    }

    /// Read the active saved gateway and its keychain token, verify it, and make it active. No
    /// active saved gateway returns `Ok(None)`; a rejected token returns its error sentence.
    pub fn restore(&self) -> Result<Option<GatewayInfo>, String> {
        self.restore_observed(|_| {})
    }

    /// Like `restore`, calling `on_change` after the connecting state and again with the final
    /// state (success or failure) so the shell can emit `gateways-changed` for both.
    pub fn restore_observed<F>(&self, mut on_change: F) -> Result<Option<GatewayInfo>, String>
    where
        F: FnMut(&GatewayStoreView),
    {
        *self.active_lock() = None;
        let config = self.config.load()?;
        let Some(saved) = active_saved(&config).cloned() else {
            let store = self.store_view_for(&config);
            on_change(&store);
            return Ok(None);
        };

        self.set_runtime_state(&saved.id, GatewayState::Connecting);
        let connecting = self.store_view_for(&config);
        on_change(&connecting);

        match self.verify_saved_gateway(&saved) {
            Ok((client, session)) => {
                let email = session_email(&session);
                let info = info_from_session(
                    saved.id.clone(),
                    display_name(&saved),
                    saved.address.clone(),
                    &session,
                );
                self.set_runtime_result(&saved.id, GatewayState::Connected, email);
                *self.active_lock() = Some(ActiveGateway { client });
                let store = self.store_view_for(&config);
                on_change(&store);
                Ok(Some(info))
            }
            Err(failure) => {
                *self.active_lock() = None;
                self.set_runtime_state(&saved.id, failure.state);
                let store = self.store_view_for(&config);
                on_change(&store);
                Err(failure.message)
            }
        }
    }

    /// Switch the active saved gateway, verify its token and return the final store. Unknown ids
    /// return an error; verification failures become unauthorized/offline states and still return
    /// `Ok(store)` with no active client.
    pub fn switch_gateway(&self, id: &str) -> Result<GatewayStoreView, String> {
        self.switch_gateway_observed(id, |_| {})
    }

    pub fn switch_gateway_observed<F>(
        &self,
        id: &str,
        mut on_change: F,
    ) -> Result<GatewayStoreView, String>
    where
        F: FnMut(&GatewayStoreView),
    {
        let mut config = self.config.load()?;
        let Some(index) = config.gateways.iter().position(|gateway| gateway.id == id) else {
            return Err(format!("no saved gateway {id}"));
        };
        let old_active = config.active_id.clone();
        config.active_id = Some(id.to_string());
        self.config.save(&config)?;

        *self.active_lock() = None;
        {
            let mut runtime = self.runtime_lock();
            deactivate_old_active(&mut runtime, old_active.as_deref(), Some(id));
            runtime.entry(id.to_string()).or_default().state = GatewayState::Connecting;
        }
        let connecting = self.store_view_for(&config);
        on_change(&connecting);

        let saved = config.gateways[index].clone();
        match self.verify_saved_gateway(&saved) {
            Ok((client, session)) => {
                let email = session_email(&session);
                self.set_runtime_result(id, GatewayState::Connected, email);
                *self.active_lock() = Some(ActiveGateway { client });
            }
            Err(failure) => {
                *self.active_lock() = None;
                self.set_runtime_state(id, failure.state);
            }
        }
        let store = self.store_view_for(&config);
        on_change(&store);
        Ok(store)
    }

    /// Check a saved gateway without changing the active id or the active client.
    pub fn check_gateway(&self, id: &str) -> Result<GatewayStoreView, String> {
        let config = self.config.load()?;
        let Some(saved) = config
            .gateways
            .iter()
            .find(|gateway| gateway.id == id)
            .cloned()
        else {
            return Err(format!("no saved gateway {id}"));
        };
        let is_active = config.active_id.as_deref() == Some(id);
        match self.verify_saved_gateway(&saved) {
            Ok((_client, session)) => {
                let email = session_email(&session);
                let state = if is_active {
                    GatewayState::Connected
                } else {
                    GatewayState::Saved
                };
                self.set_runtime_result(id, state, email);
            }
            Err(failure) => {
                self.set_runtime_state(id, failure.state);
            }
        }
        Ok(self.store_view_for(&config))
    }

    /// Update a saved gateway's label and/or address. Updating the active address reconnects with
    /// its stored token: connecting, then connected or unauthorized/offline with no active client.
    pub fn update_gateway(
        &self,
        id: &str,
        name: Option<&str>,
        address: Option<&str>,
    ) -> Result<GatewayStoreView, String> {
        self.update_gateway_observed(id, name, address, |_| {})
    }

    pub fn update_gateway_observed<F>(
        &self,
        id: &str,
        name: Option<&str>,
        address: Option<&str>,
        mut on_change: F,
    ) -> Result<GatewayStoreView, String>
    where
        F: FnMut(&GatewayStoreView),
    {
        let mut config = self.config.load()?;
        let Some(index) = config.gateways.iter().position(|gateway| gateway.id == id) else {
            return Err(format!("no saved gateway {id}"));
        };
        let old = config.gateways[index].clone();
        let normalized_address = match address {
            Some(raw) => {
                let normalized = gateway::normalize_address(raw);
                if normalized.is_empty() {
                    return Err(NO_ADDRESS.to_string());
                }
                Some(normalized)
            }
            None => None,
        };
        let new_label = match name {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => old.label.clone(),
        };
        let address_changed = normalized_address
            .as_deref()
            .is_some_and(|address| address != old.address);
        let updated = SavedGateway {
            id: old.id.clone(),
            label: new_label,
            address: normalized_address.unwrap_or_else(|| old.address.clone()),
            credential: old.credential,
        };
        config.gateways[index] = updated.clone();
        self.config.save(&config)?;

        let is_active = config.active_id.as_deref() == Some(id);
        if is_active && address_changed {
            *self.active_lock() = None;
            self.set_runtime_state(id, GatewayState::Connecting);
            let connecting = self.store_view_for(&config);
            on_change(&connecting);
            match self.verify_saved_gateway(&updated) {
                Ok((client, session)) => {
                    let email = session_email(&session);
                    self.set_runtime_result(id, GatewayState::Connected, email);
                    *self.active_lock() = Some(ActiveGateway { client });
                }
                Err(failure) => {
                    *self.active_lock() = None;
                    self.set_runtime_state(id, failure.state);
                }
            }
        }
        let store = self.store_view_for(&config);
        on_change(&store);
        Ok(store)
    }

    /// Verify the owner's cookie, save or update the gateway as cookie-authenticated, keep every
    /// other saved gateway and credential, and make it active. A refused claim saves nothing.
    pub fn claim(
        &self,
        address: &str,
        code: &str,
        email: &str,
        name: &str,
        password: &str,
    ) -> Result<GatewayInfo, String> {
        let address = gateway::normalize_address(address);
        if address.is_empty() {
            return Err(NO_ADDRESS.to_string());
        }
        let mut config = self.config.load()?;
        let existing_index = config
            .gateways
            .iter()
            .position(|gateway| gateway.address == address);
        let gateway_name = existing_index
            .and_then(|index| config.gateways[index].label.clone())
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| label_for_address(&address));
        let claimed =
            gateway::claim_gateway_labeled(&address, code, email, name, password, &gateway_name)
                .map_err(|error| error.to_string())?;
        let client = Client::with_cookie(&address, &claimed.cookie);
        let session = verified_session(&client).map_err(|error| error.to_string())?;
        let email = session_email(&session)
            .filter(|value| !value.is_empty())
            .or_else(|| {
                let fallback = claimed.email.trim();
                (!fallback.is_empty()).then(|| fallback.to_string())
            })
            .unwrap_or_default();

        let id = existing_index
            .map(|index| config.gateways[index].id.clone())
            .unwrap_or_else(|| unique_id(&config, &gateway_name));
        let previous_secret = self.credentials.get_token(&id)?;

        self.credentials.set_token(&id, &claimed.cookie)?;
        let saved = SavedGateway {
            id: id.clone(),
            label: Some(gateway_name.clone()),
            address: address.clone(),
            credential: CredentialKind::Cookie,
        };
        match existing_index {
            Some(index) => config.gateways[index] = saved,
            None => config.gateways.push(saved),
        }
        let old_active = config.active_id.clone();
        config.active_id = Some(id.clone());
        if let Err(error) = self.config.save(&config) {
            match previous_secret {
                Some(old) => {
                    let _ = self.credentials.set_token(&id, &old);
                }
                None => {
                    let _ = self.credentials.delete_token(&id);
                }
            }
            return Err(error);
        }

        {
            let mut runtime = self.runtime_lock();
            deactivate_old_active(&mut runtime, old_active.as_deref(), Some(&id));
            let entry = runtime.entry(id.clone()).or_default();
            entry.state = GatewayState::Connected;
            entry.email = (!email.is_empty()).then(|| email.clone());
        }
        *self.active_lock() = Some(ActiveGateway { client });
        Ok(GatewayInfo {
            id,
            name: gateway_name,
            address,
            email,
            setup: false,
        })
    }

    /// Alias matching the Tauri command name for callers that use the command's spelling.
    pub fn claim_gateway(
        &self,
        address: &str,
        code: &str,
        email: &str,
        name: &str,
        password: &str,
    ) -> Result<GatewayInfo, String> {
        self.claim(address, code, email, name, password)
    }

    /// Probe the public session document without an active gateway or credential.
    pub fn probe_session(&self, address: &str) -> Result<SessionInfo, String> {
        gateway::probe_session(address).map_err(|error| error.to_string())
    }

    /// Clear this device's stored session token and mark the active gateway unauthorized. The
    /// saved gateway entry stays so it can sign in again; every other saved gateway and its
    /// keychain session are untouched. Clearing the credential is local and happens even when
    /// the gateway request fails, because a network error must not leave the secret on disk after
    /// the person asked to sign out.
    fn clear_active_credential(&self) -> Result<(), String> {
        let config = self.config.load()?;
        let active_id = config.active_id.clone();
        *self.active_lock() = None;
        if let Some(id) = active_id.as_deref() {
            self.set_runtime_result(id, GatewayState::Unauthorized, None);
            self.credentials.delete_token(id)?;
        }
        Ok(())
    }

    /// Sign out the active gateway: call the gateway's sign-out route when connected, clear its
    /// stored session token, and mark it unauthorized.
    pub fn sign_out(&self) -> Result<SessionInfo, String> {
        let remote = match self.active_client() {
            Ok(client) => Some(client.sign_out().map_err(|error| error.to_string())),
            Err(_) => None,
        };
        self.clear_active_credential()?;
        let session = match remote {
            Some(Ok(session)) => session,
            Some(Err(error)) => return Err(error),
            None => SessionInfo::default(),
        };
        Ok(SessionInfo {
            setup: session.setup,
            owner: session.owner,
            email: String::new(),
            signed_in: false,
            verified: false,
        })
    }

    /// Exchange a new install token at one saved gateway's login route and replace its stored
    /// session cookie. A failed verification leaves the old keychain token, config and runtime
    /// state untouched. The saved credential is always Cookie now; a legacy Token kind is read
    /// for compatibility only and never sent as a bearer header.
    pub fn replace_token(&self, id: &str, token: &str) -> Result<GatewayStoreView, String> {
        let mut config = self.config.load()?;
        let Some(index) = config.gateways.iter().position(|gateway| gateway.id == id) else {
            return Err(format!("no saved gateway {id}"));
        };
        let saved = config.gateways[index].clone();
        let token = token.trim();
        if token.is_empty() {
            return Err(gateway::NO_TOKEN.to_string());
        }
        let label = display_name(&saved);
        let login = gateway::login_token(&saved.address, token, &label)
            .map_err(|error| error.to_string())?;
        let client = Client::with_cookie(&saved.address, &login.cookie);
        let session = verified_session(&client).map_err(|error| error.to_string())?;
        let previous_token = self.credentials.get_token(id)?;
        self.credentials.set_token(id, &login.cookie)?;
        config.gateways[index].credential = CredentialKind::Cookie;
        if let Err(error) = self.config.save(&config) {
            match previous_token {
                Some(old) => {
                    let _ = self.credentials.set_token(id, &old);
                }
                None => {
                    let _ = self.credentials.delete_token(id);
                }
            }
            return Err(error);
        }
        let email = session_email(&session);
        if config.active_id.as_deref() == Some(id) {
            self.set_runtime_result(id, GatewayState::Connected, email);
            *self.active_lock() = Some(ActiveGateway { client });
        } else {
            self.set_runtime_result(id, GatewayState::Saved, email);
        }
        Ok(self.store_view_for(&config))
    }

    /// Clear every saved gateway, every keychain token and the active client. Kept for the
    /// single-gateway compatibility tests; the Tauri shell uses `forget_gateway(id)`.
    pub fn forget(&self) -> Result<(), String> {
        *self.active_lock() = None;
        self.runtime_lock().clear();
        let config = self.config.load();
        let mut first_error = config.as_ref().err().cloned();
        if let Ok(config) = &config {
            for gateway in &config.gateways {
                if let Err(error) = self.credentials.delete_token(&gateway.id) {
                    if first_error.is_none() {
                        first_error = Some(error);
                    }
                }
            }
        }
        if let Err(error) = self.config.clear() {
            if first_error.is_none() {
                first_error = Some(error);
            }
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Remove one saved gateway and only its keychain token. If it was active, the first remaining
    /// saved gateway becomes active and is verified like a switch; with none left activeId is None.
    pub fn forget_gateway(&self, id: &str) -> Result<GatewayStoreView, String> {
        self.forget_gateway_observed(id, |_| {})
    }

    pub fn forget_gateway_observed<F>(
        &self,
        id: &str,
        mut on_change: F,
    ) -> Result<GatewayStoreView, String>
    where
        F: FnMut(&GatewayStoreView),
    {
        let mut config = self.config.load()?;
        let Some(index) = config.gateways.iter().position(|gateway| gateway.id == id) else {
            return Err(format!("no saved gateway {id}"));
        };
        let was_active = config.active_id.as_deref() == Some(id);
        config.gateways.remove(index);
        let next_active = if was_active {
            config.gateways.first().map(|gateway| gateway.id.clone())
        } else {
            config
                .active_id
                .clone()
                .filter(|active| config.gateways.iter().any(|gateway| &gateway.id == active))
        };
        config.active_id = next_active.clone();
        self.config.save(&config)?;
        if was_active {
            *self.active_lock() = None;
        }
        self.remove_runtime(id);
        let delete_result = self.credentials.delete_token(id);

        let store = if was_active {
            if let Some(next_id) = next_active {
                self.set_runtime_state(&next_id, GatewayState::Connecting);
                let connecting = self.store_view_for(&config);
                on_change(&connecting);
                let saved = config
                    .gateways
                    .iter()
                    .find(|gateway| gateway.id == next_id)
                    .cloned()
                    .expect("active gateway is in config");
                match self.verify_saved_gateway(&saved) {
                    Ok((client, session)) => {
                        let email = session_email(&session);
                        self.set_runtime_result(&next_id, GatewayState::Connected, email);
                        *self.active_lock() = Some(ActiveGateway { client });
                    }
                    Err(failure) => {
                        *self.active_lock() = None;
                        self.set_runtime_state(&next_id, failure.state);
                    }
                }
                let final_store = self.store_view_for(&config);
                on_change(&final_store);
                final_store
            } else {
                let final_store = self.store_view_for(&config);
                on_change(&final_store);
                final_store
            }
        } else {
            let final_store = self.store_view_for(&config);
            on_change(&final_store);
            final_store
        };

        if let Err(error) = delete_result {
            return Err(error);
        }
        Ok(store)
    }

    /// Read one workspace's state with the active client.
    pub fn load_workspace(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .workspace_state(workspace)
            .map_err(|error| error.to_string())
    }

    /// List workspaces and engines without starting any workspace.
    pub fn list_workspaces(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.workspaces().map_err(|error| error.to_string())
    }

    /// Read one workspace's wake progress without starting it.
    pub fn workspace_status(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .workspace_status(workspace)
            .map_err(|error| error.to_string())
    }

    /// Read one page of entries with the active client. A zero limit means the default 50 and a
    /// limit above 100 is capped at 100.
    pub fn load_entries(
        &self,
        workspace: &str,
        conversation: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        let limit = if limit == 0 {
            DEFAULT_ENTRY_LIMIT
        } else {
            limit.min(MAX_ENTRY_LIMIT)
        };
        client
            .entries(workspace, conversation, before, limit)
            .map_err(|error| error.to_string())
    }

    /// Read every provider and model in the catalog without allowlist filtering.
    pub fn provider_catalog(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .provider_catalog(workspace)
            .map_err(|error| error.to_string())
    }

    /// Read the install-wide model allowlist.
    pub fn provider_allowlist(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .provider_allowlist()
            .map_err(|error| error.to_string())
    }

    /// Replace one provider's install-wide model allowlist.
    pub fn set_provider_allowlist(
        &self,
        provider: &str,
        models: &[String],
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_provider_allowlist(provider, models)
            .map_err(|error| error.to_string())
    }

    /// Start a provider login flow and return its auth id.
    pub fn start_provider_login(
        &self,
        workspace: &str,
        provider_id: &str,
        auth_type: &str,
    ) -> Result<String, String> {
        let client = self.active_client()?;
        client
            .start_provider_login(workspace, provider_id, auth_type)
            .map_err(|error| error.to_string())
    }

    /// Forget one provider's stored credential.
    pub fn provider_logout(&self, workspace: &str, provider_id: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .provider_logout(workspace, provider_id)
            .map_err(|error| error.to_string())
    }

    /// Refresh provider authentication and model catalogs.
    pub fn refresh_providers(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .refresh_providers(workspace)
            .map_err(|error| error.to_string())
    }

    /// Answer one provider login prompt.
    pub fn answer_provider_auth(
        &self,
        workspace: &str,
        auth_id: &str,
        prompt_id: &str,
        value: &str,
        cancelled: bool,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .answer_provider_auth(workspace, auth_id, prompt_id, value, cancelled)
            .map_err(|error| error.to_string())
    }

    /// Cancel a provider login flow.
    pub fn cancel_provider_auth(&self, workspace: &str, auth_id: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .cancel_provider_auth(workspace, auth_id)
            .map_err(|error| error.to_string())
    }

    /// Set the install-wide default model.
    pub fn set_install_default_model(
        &self,
        provider: &str,
        model_id: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_install_default_model(provider, model_id)
            .map_err(|error| error.to_string())
    }

    /// Set the install-wide default thinking level.
    pub fn set_install_default_thinking(&self, level: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_install_default_thinking(level)
            .map_err(|error| error.to_string())
    }

    /// Set the install-wide default agent definition.
    pub fn set_install_default_agent(&self, definition: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_install_default_agent(definition)
            .map_err(|error| error.to_string())
    }

    /// Create and select a conversation in a workspace.
    pub fn create_conversation(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .create_conversation(workspace)
            .map_err(|error| error.to_string())
    }

    /// Select a conversation in a workspace.
    pub fn select_conversation(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .select_conversation(workspace, conversation)
            .map_err(|error| error.to_string())
    }

    /// Send a message to a conversation with its busy policy and attachment ids.
    pub fn send_message(
        &self,
        workspace: &str,
        conversation: &str,
        text: &str,
        when_busy: Option<&str>,
        attachments: &[String],
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .send_message(workspace, conversation, text, when_busy, attachments)
            .map_err(|error| error.to_string())
    }

    /// Stage one file for a later message.
    pub fn upload_attachment(
        &self,
        workspace: &str,
        name: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<Value, String> {
        let source = Box::new(BytesUploadSource::new(name, mime, bytes.to_vec()));
        self.upload_attachment_source(workspace, source, CancelToken::new())
    }

    /// Stage one file streamed from a host upload source.
    pub fn upload_attachment_source(
        &self,
        workspace: &str,
        source: Box<dyn UploadSource>,
        cancel: CancelToken,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .upload_attachment_source(workspace, source, cancel)
            .map_err(|error| error.to_string())
    }

    /// Withdraw one queued submission from a conversation's inbox.
    pub fn withdraw_submission(
        &self,
        workspace: &str,
        conversation: &str,
        submission_id: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .withdraw_submission(workspace, conversation, submission_id)
            .map_err(|error| error.to_string())
    }

    /// Abort a conversation's running turn.
    pub fn abort_conversation(&self, workspace: &str, conversation: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .abort_conversation(workspace, conversation)
            .map_err(|error| error.to_string())
    }

    /// Rename a conversation.
    pub fn rename_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        title: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .rename_conversation(workspace, conversation, title)
            .map_err(|error| error.to_string())
    }

    /// Show or hide a conversation.
    pub fn hide_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        hidden: bool,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .hide_conversation(workspace, conversation, hidden)
            .map_err(|error| error.to_string())
    }

    /// Fork a conversation at one entry.
    pub fn fork_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        at: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .fork_conversation(workspace, conversation, at)
            .map_err(|error| error.to_string())
    }

    /// Compact a conversation.
    pub fn compact_conversation(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .compact_conversation(workspace, conversation)
            .map_err(|error| error.to_string())
    }

    /// Preview compacting a conversation without applying it.
    pub fn compact_preview(&self, workspace: &str, conversation: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .compact_preview(workspace, conversation)
            .map_err(|error| error.to_string())
    }

    /// Save or clear a conversation's draft.
    pub fn save_draft(
        &self,
        workspace: &str,
        conversation: &str,
        text: &str,
        attachments: Vec<Value>,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .save_draft(workspace, conversation, text, &attachments)
            .map_err(|error| error.to_string())
    }

    /// Set per-conversation agent pins; None leaves a pin untouched and Some("") clears it.
    pub fn set_conversation_agent(
        &self,
        workspace: &str,
        conversation: &str,
        provider: Option<String>,
        model_id: Option<String>,
        thinking_level: Option<String>,
        definition: Option<String>,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_conversation_agent(
                workspace,
                conversation,
                provider.as_deref(),
                model_id.as_deref(),
                thinking_level.as_deref(),
                definition.as_deref(),
            )
            .map_err(|error| error.to_string())
    }

    /// Read the install's remote-access state with the active client.
    pub fn remote_status(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.remote_status().map_err(|error| error.to_string())
    }

    /// Preview what a Cloudflare token can see with the active client.
    pub fn remote_preview(&self, token: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .remote_preview(token)
            .map_err(|error| error.to_string())
    }

    /// Apply the remote hostname, zone and token with the active client.
    pub fn remote_apply(&self, hostname: &str, zone: &str, token: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .remote_apply(hostname, zone, token)
            .map_err(|error| error.to_string())
    }

    /// Enable the recorded remote tunnel with the active client.
    pub fn remote_enable(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.remote_enable().map_err(|error| error.to_string())
    }

    /// Check the recorded remote hostname with the active client.
    pub fn remote_check(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.remote_check().map_err(|error| error.to_string())
    }

    /// Create a workspace with the listing body the gateway accepts.
    pub fn create_workspace(&self, body: Value) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .create_workspace(body)
            .map_err(|error| error.to_string())
    }

    /// Apply a partial workspace update.
    pub fn update_workspace(&self, workspace: &str, patch: Value) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .update_workspace(workspace, patch)
            .map_err(|error| error.to_string())
    }

    /// Remove a workspace.
    pub fn remove_workspace(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .remove_workspace(workspace)
            .map_err(|error| error.to_string())
    }

    /// Invite a person from the book into a workspace.
    pub fn add_workspace_member(&self, workspace: &str, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .add_workspace_member(workspace, email)
            .map_err(|error| error.to_string())
    }

    /// Remove a member from a workspace.
    pub fn remove_workspace_member(&self, workspace: &str, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .remove_workspace_member(workspace, email)
            .map_err(|error| error.to_string())
    }

    /// Read what a support bundle for a workspace would contain.
    pub fn workspace_support_preview(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .workspace_support_preview(workspace)
            .map_err(|error| error.to_string())
    }

    /// Download a workspace support bundle: its suggested filename and raw bytes.
    pub fn download_workspace_support(&self, workspace: &str) -> Result<SupportBundle, String> {
        let client = self.active_client()?;
        client
            .download_workspace_support(workspace)
            .map_err(|error| error.to_string())
    }

    /// Download a workspace support bundle and hand it to the host destination.
    pub fn deliver_workspace_support(
        &self,
        workspace: &str,
        sink: &dyn SupportBundleSink,
    ) -> Result<BundleReceipt, String> {
        let bundle = self.download_workspace_support(workspace)?;
        sink.deliver(&bundle.filename, &bundle.bytes)
    }

    /// Read the cross-workspace runs table.
    pub fn list_runs(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.list_runs().map_err(|error| error.to_string())
    }

    /// Set one workspace's default model.
    pub fn set_workspace_default_model(
        &self,
        workspace: &str,
        provider: &str,
        model_id: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_workspace_default_model(workspace, provider, model_id)
            .map_err(|error| error.to_string())
    }

    /// Set one workspace's default thinking level.
    pub fn set_workspace_default_thinking(
        &self,
        workspace: &str,
        level: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_workspace_default_thinking(workspace, level)
            .map_err(|error| error.to_string())
    }

    /// Set one workspace's default agent definition.
    pub fn set_workspace_default_agent(
        &self,
        workspace: &str,
        definition: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_workspace_default_agent(workspace, definition)
            .map_err(|error| error.to_string())
    }

    /// Read the workspace's agents trace.
    pub fn workspace_agents(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .workspace_agents(workspace)
            .map_err(|error| error.to_string())
    }

    /// Ask the worker to reload agents, skills, commands and rules.
    pub fn reload_agents(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .reload_agents(workspace)
            .map_err(|error| error.to_string())
    }

    /// Read the workspace's slash-command catalog.
    pub fn fetch_commands(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .fetch_commands(workspace)
            .map_err(|error| error.to_string())
    }

    /// Read the workspace's secrets view.
    pub fn list_secrets(&self, workspace: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .list_secrets(workspace)
            .map_err(|error| error.to_string())
    }

    /// Save or update a secret at the requested scope.
    pub fn put_secret(&self, workspace: &str, scope: &str, body: Value) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .put_secret(workspace, scope, body)
            .map_err(|error| error.to_string())
    }

    /// Change only the value of an existing secret.
    pub fn rotate_secret(
        &self,
        workspace: &str,
        scope: &str,
        name: &str,
        value: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .rotate_secret(workspace, scope, name, value)
            .map_err(|error| error.to_string())
    }

    /// Delete one secret at the requested scope.
    pub fn delete_secret(&self, workspace: &str, scope: &str, name: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .delete_secret(workspace, scope, name)
            .map_err(|error| error.to_string())
    }

    /// Answer one waiting secret request with the card's payload unchanged.
    pub fn answer_secret_request(
        &self,
        workspace: &str,
        conversation: &str,
        request_id: &str,
        input: Value,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .answer_secret_request(workspace, conversation, request_id, input)
            .map_err(|error| error.to_string())
    }

    /// Cancel one waiting secret request.
    pub fn cancel_secret_request(
        &self,
        workspace: &str,
        conversation: &str,
        request_id: &str,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .cancel_secret_request(workspace, conversation, request_id)
            .map_err(|error| error.to_string())
    }

    /// Read the book of people.
    pub fn list_people(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.list_people().map_err(|error| error.to_string())
    }

    /// Add a person to the book.
    pub fn add_person(&self, body: Value) -> Result<Value, String> {
        let client = self.active_client()?;
        client.add_person(body).map_err(|error| error.to_string())
    }

    /// Revoke a person's access.
    pub fn revoke_person(&self, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .revoke_person(email)
            .map_err(|error| error.to_string())
    }

    /// Restore a revoked person's access.
    pub fn restore_person(&self, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .restore_person(email)
            .map_err(|error| error.to_string())
    }

    /// Replace the model allowlist for one person.
    pub fn set_person_models(&self, email: &str, models: &[String]) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_person_models(email, models)
            .map_err(|error| error.to_string())
    }

    /// Allow or refuse a person making their own rooms.
    pub fn set_person_can_create(&self, email: &str, can_create: bool) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_person_can_create(email, can_create)
            .map_err(|error| error.to_string())
    }

    /// Create or replace one invited person's invite link.
    pub fn create_invite_link(&self, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .create_invite_link(email)
            .map_err(|error| error.to_string())
    }

    /// Create or replace one active person's reset link.
    pub fn create_reset_link(&self, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .create_reset_link(email)
            .map_err(|error| error.to_string())
    }

    /// End every session belonging to one person.
    pub fn revoke_person_sessions(&self, email: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .revoke_person_sessions(email)
            .map_err(|error| error.to_string())
    }

    /// Read the gateway update status document.
    pub fn update_status(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.update_status().map_err(|error| error.to_string())
    }

    /// Force the gateway to check for a newer release now.
    pub fn check_update(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.check_update().map_err(|error| error.to_string())
    }

    /// Start installing a release. Omitted options are left out of the body.
    pub fn apply_update(
        &self,
        tag: Option<String>,
        drain: Option<String>,
        clean_vms: Option<bool>,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .apply_update(tag.as_deref(), drain.as_deref(), clean_vms)
            .map_err(|error| error.to_string())
    }

    /// Replace the running process with the swapped binary.
    pub fn restart_update(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.restart_update().map_err(|error| error.to_string())
    }

    /// Roll back to the last good build.
    pub fn rollback_update(&self) -> Result<Value, String> {
        let client = self.active_client()?;
        client.rollback_update().map_err(|error| error.to_string())
    }

    /// Change the update channel and/or automatic check setting.
    pub fn set_update_settings(
        &self,
        channel: Option<String>,
        auto_check: Option<bool>,
    ) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .set_update_settings(channel.as_deref(), auto_check)
            .map_err(|error| error.to_string())
    }

    /// Read the newest releases, optionally including pre-releases.
    pub fn update_releases(&self, include_prerelease: bool, limit: usize) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .update_releases(include_prerelease, limit)
            .map_err(|error| error.to_string())
    }

    /// Read one release by its tag.
    pub fn update_release(&self, tag: &str) -> Result<Value, String> {
        let client = self.active_client()?;
        client
            .update_release(tag)
            .map_err(|error| error.to_string())
    }

    /// Read the notes for several release tags in one request.
    pub fn update_notes(&self, tags: &[String]) -> Result<Value, String> {
        let client = self.active_client()?;
        client.update_notes(tags).map_err(|error| error.to_string())
    }

    fn verify_saved_gateway(
        &self,
        saved: &SavedGateway,
    ) -> Result<(Client, SessionInfo), VerificationFailure> {
        // Only the fresh `session:<id>` slot is read. Legacy `gateway:<id>` items are never
        // touched: reading them triggers the macOS keychain prompt after code signing changed.
        let secret = match self.credentials.get_token(&saved.id) {
            Ok(secret) => secret
                .map(|secret| secret.trim().to_string())
                .filter(|secret| !secret.is_empty()),
            Err(message) => {
                return Err(VerificationFailure {
                    state: failure_state(&message),
                    message,
                });
            }
        };
        let Some(secret) = secret else {
            let message = format!(
                "gateway: no saved session token in the keychain for {}",
                display_name(saved)
            );
            return Err(VerificationFailure {
                state: failure_state(&message),
                message,
            });
        };
        let client = Client::with_cookie(&saved.address, &secret);
        verified_session(&client)
            .map(|session| (client, session))
            .map_err(|error| VerificationFailure {
                state: gateway_error_state(&error),
                message: error.to_string(),
            })
    }
}

fn active_saved(config: &GatewayConfig) -> Option<&SavedGateway> {
    config
        .active_id
        .as_deref()
        .and_then(|id| config.gateways.iter().find(|gateway| gateway.id == id))
}

fn deactivate_old_active(
    runtime: &mut HashMap<String, RuntimeGateway>,
    old_active: Option<&str>,
    new_active: Option<&str>,
) {
    let Some(old) = old_active else {
        return;
    };
    if Some(old) == new_active {
        return;
    }
    if let Some(entry) = runtime.get_mut(old) {
        if matches!(
            entry.state,
            GatewayState::Connected | GatewayState::Connecting
        ) {
            entry.state = GatewayState::Saved;
        }
    }
}

/// Verify that the session cookie opens an authenticated route. `GET /api/session` is public and
/// answers 200 with `signedIn: false` for a bad cookie, so the workspace listing is the auth
/// proof and carries the gateway's 401 sentence. Nothing is saved or activated before this passes.
fn verified_session(client: &Client) -> Result<SessionInfo, GatewayError> {
    let session = client.session()?;
    client.workspaces()?;
    Ok(session)
}

fn failure_state(error: &str) -> GatewayState {
    let lower = error.to_ascii_lowercase();
    if lower.contains("401")
        || lower.contains("403")
        || lower.contains("unauthorized")
        || lower.contains("forbidden")
        || lower.contains("token")
        || lower.contains("auth")
        || lower.contains("sign in")
    {
        GatewayState::Unauthorized
    } else {
        GatewayState::Offline
    }
}

fn gateway_error_state(error: &GatewayError) -> GatewayState {
    if let GatewayError::Status(status) = error {
        if status.status == 401 || status.status == 403 {
            return GatewayState::Unauthorized;
        }
        if status.status >= 500 || status.code.as_deref() == Some(gateway::GATEWAY_DOWN_CODE) {
            return GatewayState::Offline;
        }
        return failure_state(&status.message);
    }
    failure_state(&error.to_string())
}

fn session_email(session: &SessionInfo) -> Option<String> {
    let email = if session.email.is_empty() {
        &session.owner
    } else {
        &session.email
    };
    if email.is_empty() {
        None
    } else {
        Some(email.clone())
    }
}

fn info_from_session(
    id: String,
    name: String,
    address: String,
    session: &SessionInfo,
) -> GatewayInfo {
    GatewayInfo {
        id,
        name,
        address,
        email: session_email(session).unwrap_or_default(),
        setup: session.setup,
    }
}

fn display_name(saved: &SavedGateway) -> String {
    saved
        .label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| label_for_address(&saved.address))
}

/// The saved gateway name a shared login uses: a non-empty requested label, otherwise an
/// existing saved label at the same address, otherwise the address host derived label.
fn gateway_name(config: &GatewayConfig, address: &str, label: Option<&str>) -> String {
    label
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            config
                .gateways
                .iter()
                .find(|gateway| gateway.address == address)
                .and_then(|gateway| gateway.label.clone())
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| label_for_address(address))
}

fn label_for_address(address: &str) -> String {
    let host = reqwest::Url::parse(address)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string));
    let Some(host) = host.filter(|host| !host.is_empty()) else {
        return "gateway".to_string();
    };
    if host.chars().next().is_some_and(|ch| ch.is_ascii_digit()) {
        return host;
    }
    host.split('.')
        .next()
        .filter(|part| !part.is_empty())
        .unwrap_or(&host)
        .to_string()
}

fn slug(value: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in value.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
    }
    let trimmed = slug.trim_end_matches('-');
    if trimmed.is_empty() {
        "gateway".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_id(config: &GatewayConfig, label: &str) -> String {
    let base = slug(label);
    if !config.gateways.iter().any(|gateway| gateway.id == base) {
        return base;
    }
    let mut suffix = 2;
    loop {
        let candidate = format!("{base}-{suffix}");
        if !config
            .gateways
            .iter()
            .any(|gateway| gateway.id == candidate)
        {
            return candidate;
        }
        suffix += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_come_from_the_address_host() {
        assert_eq!(
            label_for_address("https://coding.tailed76ef.ts.net"),
            "coding"
        );
        assert_eq!(
            label_for_address("http://192.168.50.86:7777"),
            "192.168.50.86"
        );
        assert_eq!(label_for_address("http://localhost:7777"), "localhost");
    }

    #[test]
    fn ids_stay_unique_in_the_saved_list() {
        let config = GatewayConfig {
            gateways: vec![SavedGateway {
                id: "coding".to_string(),
                label: Some("Coding".to_string()),
                address: "https://coding.example".to_string(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("coding".to_string()),
        };
        assert_eq!(unique_id(&config, "Home"), "home");
        assert_eq!(unique_id(&config, "Coding"), "coding-2");
    }

    #[test]
    fn failure_state_distinguishes_auth_from_network() {
        assert_eq!(
            failure_state("that is not this install's token"),
            GatewayState::Unauthorized
        );
        assert_eq!(failure_state("unauthorized"), GatewayState::Unauthorized);
        assert_eq!(
            failure_state("gateway request failed: connection refused"),
            GatewayState::Offline
        );
    }

    #[test]
    fn gateway_error_state_uses_http_status_codes() {
        let forbidden = GatewayError::Status(crate::gateway::HttpError {
            status: 403,
            code: None,
            message: "access denied".to_string(),
        });
        assert_eq!(gateway_error_state(&forbidden), GatewayState::Unauthorized);
        let server = GatewayError::Status(crate::gateway::HttpError {
            status: 500,
            code: None,
            message: "server exploded".to_string(),
        });
        assert_eq!(gateway_error_state(&server), GatewayState::Offline);
        let down = GatewayError::Status(crate::gateway::HttpError {
            status: 200,
            code: Some(crate::gateway::GATEWAY_DOWN_CODE.to_string()),
            message: "auth token".to_string(),
        });
        assert_eq!(gateway_error_state(&down), GatewayState::Offline);
    }
}
