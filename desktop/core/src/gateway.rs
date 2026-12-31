use std::fmt;
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use reqwest::blocking::multipart::{Form, Part};
use reqwest::blocking::{Client as HttpClient, Response};
use reqwest::header::{ACCEPT, CONTENT_DISPOSITION, CONTENT_TYPE, COOKIE, SET_COOKIE};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;

use crate::native::{
    check_upload_size, BytesUploadSource, CancelToken, UploadSource, ATTACHMENT_TOO_LARGE,
    MAX_ATTACHMENT_BYTES, UPLOAD_CANCELLED,
};

pub const NO_TOKEN: &str = "gateway: no install token";
/// The code and sentence a gateway-down refusal carries to the view.
pub const GATEWAY_DOWN_CODE: &str = "gateway_down";
pub const GATEWAY_DOWN_MESSAGE: &str = "the gateway is down";
pub const DEFAULT_ENTRY_LIMIT: usize = 50;
pub const MAX_ENTRY_LIMIT: usize = 100;

/// The stream asks for the newest page only when this query parameter is present. A stream
/// without it keeps the legacy full-history behaviour that the old `ui/` console uses.
pub const STREAM_LAZY_QUERY: &str = "pages=1";

/// Paths are normalised into these constants/builders so a protocol rename is one edit here.
pub const SESSION_PATH: &str = "/api/session";
pub const SESSION_TOKEN_PATH: &str = "/api/session/token";
pub const SESSION_VERIFY_PATH: &str = "/api/session/verify";
pub const SESSION_DEVICES_PATH: &str = "/api/session/devices";
pub const SESSION_SIGN_OUT_ALL_PATH: &str = "/api/session/sign-out-all";
pub const ACCOUNT_PASSWORD_PATH: &str = "/api/account/password";
pub const LINKS_REDEEM_PATH: &str = "/api/links/redeem";
pub const WORKSPACES_PATH: &str = "/api/workspaces";
pub const SESSION_COOKIE: &str = "acornd_session";
pub const SETUP_CLAIM_PATH: &str = "/api/setup/claim";
/// Desktop browser passkey handoff routes (ADR 0045). The desktop only holds the verifier and
/// exchanges the approved one-time code for a normal device session cookie.
pub const HANDOFF_PATH: &str = "/api/desktop/handoff";
pub const HANDOFF_POLL_PATH: &str = "/api/desktop/handoff/poll";
pub const HANDOFF_CANCEL_PATH: &str = "/api/desktop/handoff/cancel";
pub const HANDOFF_REDEEM_PATH: &str = "/api/desktop/handoff/redeem";
/// The device client this shell reports for its own login sessions (display metadata only).
pub const DESKTOP_CLIENT: &str = "desktop";
/// The machine-readable refusal a sensitive route answers with when step-up is stale.
pub const STEP_UP_REQUIRED: &str = "step_up_required";

/// A non-2xx answer from the gateway, carrying the status, the optional machine-readable code
/// the gateway wrote in a JSON error body, and the sentence for the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpError {
    pub status: u16,
    pub code: Option<String>,
    pub message: String,
}

impl HttpError {
    /// The machine-readable code a step-up refusal or another JSON error carries.
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }
}

impl fmt::Display for HttpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Shell methods return String errors to Tauri. A step-up refusal carries its code and
        // status in a stable JSON envelope so bridgeTauri can rebuild a structured error for
        // slice 6c's dialog; every other error keeps the gateway's sentence unchanged.
        if self.code.as_deref() == Some(STEP_UP_REQUIRED) {
            let encoded = json!({
                "error": STEP_UP_REQUIRED,
                "status": self.status,
                "message": self.message,
            });
            return write!(f, "{encoded}");
        }
        if self.message.is_empty() {
            write!(f, "gateway: status {}", self.status)
        } else {
            write!(f, "{}", self.message)
        }
    }
}

impl std::error::Error for HttpError {}

#[derive(Debug)]
pub enum GatewayError {
    NoToken,
    Status(HttpError),
    Transport(reqwest::Error),
    Stream(String),
    Protocol(String),
}

impl fmt::Display for GatewayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GatewayError::NoToken => write!(f, "{NO_TOKEN}"),
            GatewayError::Status(error) => write!(f, "{error}"),
            GatewayError::Transport(error) => write!(f, "gateway request failed: {error}"),
            GatewayError::Stream(error) => write!(f, "{error}"),
            GatewayError::Protocol(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for GatewayError {}

/// One server-sent event: its name and its raw data payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub name: String,
    pub data: String,
}

/// A support bundle downloaded from the gateway: the filename it suggested and the raw bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupportBundle {
    pub filename: String,
    pub bytes: Vec<u8>,
}

/// The fields `GET /api/session` answers with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    #[serde(default)]
    pub setup: bool,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub signed_in: bool,
    #[serde(default)]
    pub verified: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Credential {
    Cookie(String),
    Anonymous,
}

/// Client for one install.
#[derive(Clone)]
pub struct Client {
    base_url: String,
    credential: Credential,
    http: HttpClient,
    stream: HttpClient,
}

impl Client {
    /// Build a client that sends the device session cookie stored in the keychain. Normal desktop
    /// requests are cookie-authenticated; the install token is only exchanged at login.
    pub fn with_cookie(base_url: &str, cookie_value: &str) -> Self {
        Self::build(
            base_url,
            Credential::Cookie(cookie_value.trim().to_string()),
        )
    }

    /// Build a client with no credential, for the public probe and claim routes.
    pub fn anonymous(base_url: &str) -> Self {
        Self::build(base_url, Credential::Anonymous)
    }

    fn build(base_url: &str, credential: Credential) -> Self {
        let base_url = normalize_address(base_url);
        let http = HttpClient::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| HttpClient::new());
        // The stream stays open while nothing is said, so it has no overall timeout.
        let stream = HttpClient::builder()
            .build()
            .unwrap_or_else(|_| HttpClient::new());
        Self {
            base_url,
            credential,
            http,
            stream,
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    fn authorize(
        &self,
        request: reqwest::blocking::RequestBuilder,
    ) -> Result<reqwest::blocking::RequestBuilder, GatewayError> {
        match &self.credential {
            Credential::Cookie(value) => {
                if value.is_empty() {
                    return Err(GatewayError::NoToken);
                }
                Ok(request.header(COOKIE, format!("{SESSION_COOKIE}={value}")))
            }
            Credential::Anonymous => Ok(request),
        }
    }

    fn get(&self, path: &str) -> Result<Response, GatewayError> {
        let request = self.authorize(self.http.get(self.url(path)))?;
        let response = request.send().map_err(GatewayError::Transport)?;
        ensure_success(response)
    }

    fn send_json(
        &self,
        method: reqwest::Method,
        path: &str,
        body: &Value,
    ) -> Result<Response, GatewayError> {
        let request = self.authorize(self.http.request(method, self.url(path)).json(body))?;
        let response = request.send().map_err(GatewayError::Transport)?;
        ensure_success(response)
    }

    fn post_json(&self, path: &str, body: Value) -> Result<Value, GatewayError> {
        let response = self.send_json(reqwest::Method::POST, path, &body)?;
        read_json_body(response)
    }

    fn put_json(&self, path: &str, body: Value) -> Result<Value, GatewayError> {
        let response = self.send_json(reqwest::Method::PUT, path, &body)?;
        read_json_body(response)
    }

    fn delete_json(&self, path: &str) -> Result<Value, GatewayError> {
        let request = self.authorize(self.http.request(reqwest::Method::DELETE, self.url(path)))?;
        let response = request.send().map_err(GatewayError::Transport)?;
        let response = ensure_success(response)?;
        read_json_body(response)
    }

    /// Read the session document: whether the install still needs setup and who it belongs to.
    /// With a bearer install token this is also the cheapest token check.
    pub fn session(&self) -> Result<SessionInfo, GatewayError> {
        let response = self.get(SESSION_PATH)?;
        read_json_body(response)
    }

    /// Sign out the current session and read the signed-out session document. The gateway
    /// clears the browser cookie; on desktop the shell also drops the stored credential.
    pub fn sign_out(&self) -> Result<SessionInfo, GatewayError> {
        let request = self.authorize(
            self.http
                .request(reqwest::Method::DELETE, self.url(SESSION_PATH)),
        )?;
        let response = request.send().map_err(GatewayError::Transport)?;
        let response = ensure_success(response)?;
        read_json_body(response)
    }

    /// Step up with the password for a sensitive action. Answers with the updated session document.
    pub fn verify_session(&self, password: &str) -> Result<SessionInfo, GatewayError> {
        let response = self.send_json(
            reqwest::Method::POST,
            SESSION_VERIFY_PATH,
            &json!({"password": password}),
        )?;
        read_json_body(response)
    }

    /// Change the signed-in person's own password. The current device stays signed in.
    pub fn change_password(&self, password: &str) -> Result<SessionInfo, GatewayError> {
        let response = self.send_json(
            reqwest::Method::POST,
            ACCOUNT_PASSWORD_PATH,
            &json!({"password": password}),
        )?;
        read_json_body(response)
    }

    /// List this person's device sessions. The gateway answers {"devices":[...]} with no hashes.
    pub fn session_devices(&self) -> Result<Value, GatewayError> {
        let response = self.get(SESSION_DEVICES_PATH)?;
        read_json_body(response)
    }

    /// Revoke one of this person's device sessions, returning the remaining device list.
    pub fn revoke_session(&self, id: &str) -> Result<Value, GatewayError> {
        let path = format!("{SESSION_DEVICES_PATH}/{}", encode_component(id));
        self.delete_json(&path)
    }

    /// End every session for this person and read the signed-out session document.
    pub fn sign_out_all(&self) -> Result<SessionInfo, GatewayError> {
        let response =
            self.send_json(reqwest::Method::POST, SESSION_SIGN_OUT_ALL_PATH, &json!({}))?;
        read_json_body(response)
    }

    /// Read the workspace listing and engine list.
    pub fn workspaces(&self) -> Result<Value, GatewayError> {
        let response = self.get(WORKSPACES_PATH)?;
        read_json_body(response)
    }

    /// Read one workspace's state document.
    pub fn workspace_state(&self, workspace: &str) -> Result<Value, GatewayError> {
        let response = self.get(&workspace_state_path(workspace))?;
        read_json_body(response)
    }

    /// Read one workspace's wake progress without starting it.
    pub fn workspace_status(&self, workspace: &str) -> Result<Value, GatewayError> {
        let response = self.get(&workspace_status_path(workspace))?;
        read_json_body(response)
    }

    /// Create a workspace with the listing body the gateway accepts, returning the updated listing.
    pub fn create_workspace(&self, body: Value) -> Result<Value, GatewayError> {
        self.post_json("/api/workspaces", body)
    }

    /// Apply a partial workspace update, returning the updated listing.
    pub fn update_workspace(&self, workspace: &str, patch: Value) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "update");
        self.post_json(&path, patch)
    }

    /// Remove a workspace, returning the updated listing.
    pub fn remove_workspace(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "remove");
        self.post_json(&path, json!({}))
    }

    /// Invite a person from the book into a workspace, returning the updated listing.
    pub fn add_workspace_member(
        &self,
        workspace: &str,
        email: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "members");
        self.post_json(&path, json!({"email": email}))
    }

    /// Remove a member from a workspace, returning the updated listing.
    pub fn remove_workspace_member(
        &self,
        workspace: &str,
        email: &str,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("members/{}", encode_component(email));
        let path = workspace_scoped_path(workspace, &suffix);
        self.delete_json(&path)
    }

    /// Read what a support bundle for a workspace would contain.
    pub fn workspace_support_preview(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "support/preview");
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Download a workspace support bundle: its suggested filename and raw gzip bytes.
    pub fn download_workspace_support(
        &self,
        workspace: &str,
    ) -> Result<SupportBundle, GatewayError> {
        let path = workspace_scoped_path(workspace, "support/bundle");
        let response = self.get(&path)?;
        if is_html_response(&html_content_type(response.headers()), "") {
            return Err(gateway_down(response.status().as_u16()));
        }
        let filename = support_filename(response.headers(), workspace);
        let bytes = response.bytes().map_err(GatewayError::Transport)?.to_vec();
        Ok(SupportBundle { filename, bytes })
    }

    /// Read the cross-workspace runs table.
    pub fn list_runs(&self) -> Result<Value, GatewayError> {
        let response = self.get("/api/runs")?;
        read_json_body(response)
    }

    /// Read every provider with every model it has, unfiltered by the allowlist. An empty
    /// workspace omits the query; a named workspace is URL-encoded.
    pub fn provider_catalog(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = if workspace.is_empty() {
            "/api/providers/catalog".to_string()
        } else {
            format!(
                "/api/providers/catalog?workspace={}",
                encode_component(workspace)
            )
        };
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Read the install-wide model allowlist.
    pub fn provider_allowlist(&self) -> Result<Value, GatewayError> {
        let response = self.get("/api/providers/allowlist")?;
        read_json_body(response)
    }

    /// Replace one provider's install-wide allowlist. An empty list means every model.
    pub fn set_provider_allowlist(
        &self,
        provider: &str,
        models: &[String],
    ) -> Result<Value, GatewayError> {
        self.put_json(
            "/api/providers/allowlist",
            json!({"provider": provider, "models": models}),
        )
    }

    /// Start a provider login flow and return its auth id. The prompts and results arrive as
    /// `type: "auth"` frames on the workspace stream.
    pub fn start_provider_login(
        &self,
        workspace: &str,
        provider_id: &str,
        auth_type: &str,
    ) -> Result<String, GatewayError> {
        let path = workspace_scoped_path(workspace, "providers/login");
        let value = self.post_json(
            &path,
            json!({"providerId": provider_id, "authType": auth_type}),
        )?;
        value
            .get("authId")
            .and_then(Value::as_str)
            .filter(|auth_id| !auth_id.is_empty())
            .map(str::to_string)
            .ok_or_else(|| {
                GatewayError::Protocol(
                    "gateway: provider login response did not include an authId".to_string(),
                )
            })
    }

    /// Forget one provider's stored credential.
    pub fn provider_logout(
        &self,
        workspace: &str,
        provider_id: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "providers/logout");
        self.post_json(&path, json!({"providerId": provider_id}))
    }

    /// Ask the worker to refresh provider authentication and model catalogs.
    pub fn refresh_providers(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "providers/refresh");
        self.post_json(&path, json!({}))
    }

    /// Answer one provider login prompt, or reject it with `cancelled`.
    pub fn answer_provider_auth(
        &self,
        workspace: &str,
        auth_id: &str,
        prompt_id: &str,
        value: &str,
        cancelled: bool,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "auth/answer");
        self.post_json(
            &path,
            json!({
                "authId": auth_id,
                "promptId": prompt_id,
                "value": value,
                "cancelled": cancelled,
            }),
        )
    }

    /// Cancel a running provider login flow.
    pub fn cancel_provider_auth(
        &self,
        workspace: &str,
        auth_id: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "auth/cancel");
        self.post_json(&path, json!({"authId": auth_id}))
    }

    /// Set the install-wide default model.
    pub fn set_install_default_model(
        &self,
        provider: &str,
        model_id: &str,
    ) -> Result<Value, GatewayError> {
        self.post_json(
            "/api/defaults/model",
            json!({"provider": provider, "modelId": model_id}),
        )
    }

    /// Set the install-wide default thinking level.
    pub fn set_install_default_thinking(&self, level: &str) -> Result<Value, GatewayError> {
        self.post_json("/api/defaults/thinking", json!({"level": level}))
    }

    /// Set the install-wide default agent definition.
    pub fn set_install_default_agent(&self, definition: &str) -> Result<Value, GatewayError> {
        self.post_json("/api/defaults/agent", json!({"definition": definition}))
    }

    /// Set one workspace's default model, returning the workspace state.
    pub fn set_workspace_default_model(
        &self,
        workspace: &str,
        provider: &str,
        model_id: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "default-model");
        self.post_json(&path, json!({"provider": provider, "modelId": model_id}))
    }

    /// Set one workspace's default thinking level, returning the workspace state.
    pub fn set_workspace_default_thinking(
        &self,
        workspace: &str,
        level: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "default-thinking");
        self.post_json(&path, json!({"level": level}))
    }

    /// Set one workspace's default agent definition, returning the workspace state.
    pub fn set_workspace_default_agent(
        &self,
        workspace: &str,
        definition: &str,
    ) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "default-agent");
        self.post_json(&path, json!({"definition": definition}))
    }

    /// Read the workspace's agents trace: defaults, skills and agents.
    pub fn workspace_agents(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "agents");
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Ask the worker to re-read agents, skills, commands and rules for a workspace.
    pub fn reload_agents(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "agents/reload");
        self.post_json(&path, json!({}))
    }

    /// Read the workspace's slash-command catalog as the worker answered it.
    pub fn fetch_commands(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "commands");
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Create a conversation in a workspace and select it. The gateway answers with the new state.
    pub fn create_conversation(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "conversations");
        self.post_json(&path, json!({}))
    }

    /// Select one conversation in a workspace. The gateway answers with the state.
    pub fn select_conversation(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "select");
        self.post_json(&path, json!({}))
    }

    /// Send a message to a conversation with its busy policy and attachment ids.
    pub fn send_message(
        &self,
        workspace: &str,
        conversation: &str,
        text: &str,
        when_busy: Option<&str>,
        attachments: &[String],
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "messages");
        self.post_json(
            &path,
            json!({
                "text": text,
                "whenBusy": when_busy.unwrap_or("followUp"),
                "attachments": attachments,
            }),
        )
    }

    /// Stage one file for a later message. The gateway answers with its attachment object.
    pub fn upload_attachment(
        &self,
        workspace: &str,
        name: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<Value, GatewayError> {
        let source = Box::new(BytesUploadSource::new(name, mime, bytes.to_vec()));
        self.upload_attachment_source(workspace, source, CancelToken::new())
    }

    /// Stage one file streamed from a host source. The per-file cap and cancellation are
    /// enforced while bytes are read.
    pub fn upload_attachment_source(
        &self,
        workspace: &str,
        source: Box<dyn UploadSource>,
        cancel: CancelToken,
    ) -> Result<Value, GatewayError> {
        check_upload_size(source.size()).map_err(GatewayError::Protocol)?;
        if cancel.is_cancelled() {
            return Err(GatewayError::Protocol(UPLOAD_CANCELLED.to_string()));
        }
        let name = source.name().to_string();
        let mime = source.mime().trim().to_string();
        let mime = if mime.is_empty() {
            "application/octet-stream".to_string()
        } else {
            mime
        };
        let size = source.size();
        let reader = source.into_reader().map_err(GatewayError::Protocol)?;
        let overflow = Arc::new(AtomicBool::new(false));
        let upload = UploadReader {
            inner: reader,
            cancel: cancel.clone(),
            overflow: overflow.clone(),
            read: 0,
        };
        let part = match size {
            Some(length) => Part::reader_with_length(upload, length),
            None => Part::reader(upload),
        };
        let part = part
            .file_name(name)
            .mime_str(&mime)
            .map_err(GatewayError::Transport)?;
        let form = Form::new().part("file", part);
        let path = workspace_scoped_path(workspace, "attachments");
        let request = self.authorize(self.http.post(self.url(&path)).multipart(form))?;
        let response = match request.send() {
            Ok(response) => response,
            Err(error) => {
                if cancel.is_cancelled() {
                    return Err(GatewayError::Protocol(UPLOAD_CANCELLED.to_string()));
                }
                if overflow.load(Ordering::SeqCst) {
                    return Err(GatewayError::Protocol(ATTACHMENT_TOO_LARGE.to_string()));
                }
                return Err(GatewayError::Transport(error));
            }
        };
        let response = ensure_success(response)?;
        read_json_body(response)
    }

    /// Withdraw one queued submission from a conversation's inbox.
    pub fn withdraw_submission(
        &self,
        workspace: &str,
        conversation: &str,
        submission_id: &str,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("inbox/{}/withdraw", encode_component(submission_id));
        let path = conversation_scoped_path(workspace, conversation, &suffix);
        self.post_json(&path, json!({}))
    }

    /// Abort the conversation's running turn.
    pub fn abort_conversation(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "abort");
        self.post_json(&path, json!({}))
    }

    /// Rename a conversation. The gateway answers with the new state.
    pub fn rename_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        title: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "rename");
        self.post_json(&path, json!({"title": title}))
    }

    /// Show or hide a conversation. The gateway answers with the new state.
    pub fn hide_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        hidden: bool,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "hide");
        self.post_json(&path, json!({"hidden": hidden}))
    }

    /// Fork a conversation at one entry. The gateway forks and selects the new conversation.
    pub fn fork_conversation(
        &self,
        workspace: &str,
        conversation: &str,
        at: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "fork");
        self.post_json(&path, json!({"at": at}))
    }

    /// Compact a conversation. The gateway answers with the new state.
    pub fn compact_conversation(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "compact");
        self.post_json(&path, json!({}))
    }

    /// Preview what compacting a conversation would do without changing it.
    pub fn compact_preview(
        &self,
        workspace: &str,
        conversation: &str,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "compact-preview");
        self.post_json(&path, json!({}))
    }

    /// Save or clear a conversation's draft. The gateway answers with the stored draft.
    pub fn save_draft(
        &self,
        workspace: &str,
        conversation: &str,
        text: &str,
        attachments: &[Value],
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "draft");
        self.post_json(&path, json!({"text": text, "attachments": attachments}))
    }

    /// Set per-conversation agent pins. Some fields are sent (an empty string clears the pin);
    /// None fields are omitted so the gateway leaves them alone.
    pub fn set_conversation_agent(
        &self,
        workspace: &str,
        conversation: &str,
        provider: Option<&str>,
        model_id: Option<&str>,
        thinking_level: Option<&str>,
        definition: Option<&str>,
    ) -> Result<Value, GatewayError> {
        let path = conversation_scoped_path(workspace, conversation, "agent");
        let mut body = serde_json::Map::new();
        if let Some(provider) = provider {
            body.insert("provider".to_string(), json!(provider));
        }
        if let Some(model_id) = model_id {
            body.insert("modelId".to_string(), json!(model_id));
        }
        if let Some(thinking_level) = thinking_level {
            body.insert("thinkingLevel".to_string(), json!(thinking_level));
        }
        if let Some(definition) = definition {
            body.insert("definition".to_string(), json!(definition));
        }
        self.post_json(&path, Value::Object(body))
    }

    /// Read what the install recorded for remote access.
    pub fn remote_status(&self) -> Result<Value, GatewayError> {
        let response = self.get("/api/remote")?;
        read_json_body(response)
    }

    /// Ask what a pasted Cloudflare token can see. The token is sent and not stored.
    pub fn remote_preview(&self, token: &str) -> Result<Value, GatewayError> {
        self.post_json("/api/remote/preview", json!({"token": token}))
    }

    /// Make Cloudflare match the requested hostname and zone with the given token.
    pub fn remote_apply(
        &self,
        hostname: &str,
        zone: &str,
        token: &str,
    ) -> Result<Value, GatewayError> {
        self.post_json(
            "/api/remote/apply",
            json!({"hostname": hostname, "zone": zone, "token": token}),
        )
    }

    /// Turn on the recorded remote tunnel, restarting the gateway when needed.
    pub fn remote_enable(&self) -> Result<Value, GatewayError> {
        self.post_json("/api/remote/enable", json!({}))
    }

    /// Check the recorded remote hostname from outside.
    pub fn remote_check(&self) -> Result<Value, GatewayError> {
        self.post_json("/api/remote/check", json!({}))
    }

    /// Read the workspace's secrets view: workspace, global, own and effective entries.
    pub fn list_secrets(&self, workspace: &str) -> Result<Value, GatewayError> {
        let path = workspace_scoped_path(workspace, "secrets");
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Save or update a secret at the requested scope, passing the body through unchanged.
    pub fn put_secret(
        &self,
        workspace: &str,
        scope: &str,
        body: Value,
    ) -> Result<Value, GatewayError> {
        let path = secret_path(workspace, scope, "")?;
        self.post_json(&path, body)
    }

    /// Change only the value of an existing secret.
    pub fn rotate_secret(
        &self,
        workspace: &str,
        scope: &str,
        name: &str,
        value: &str,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("/{}/rotate", encode_component(name));
        let path = secret_path(workspace, scope, &suffix)?;
        self.post_json(&path, json!({"value": value}))
    }

    /// Delete one secret at the requested scope.
    pub fn delete_secret(
        &self,
        workspace: &str,
        scope: &str,
        name: &str,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("/{}", encode_component(name));
        let path = secret_path(workspace, scope, &suffix)?;
        self.delete_json(&path)
    }

    /// Answer one waiting secret request with the card's payload unchanged.
    pub fn answer_secret_request(
        &self,
        workspace: &str,
        conversation: &str,
        request_id: &str,
        input: Value,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("secrets/{}", encode_component(request_id));
        let path = conversation_scoped_path(workspace, conversation, &suffix);
        self.post_json(&path, input)
    }

    /// Cancel one waiting secret request.
    pub fn cancel_secret_request(
        &self,
        workspace: &str,
        conversation: &str,
        request_id: &str,
    ) -> Result<Value, GatewayError> {
        let suffix = format!("secrets/{}", encode_component(request_id));
        let path = conversation_scoped_path(workspace, conversation, &suffix);
        self.post_json(&path, json!({"cancelled": true}))
    }

    /// Read the book of people.
    pub fn list_people(&self) -> Result<Value, GatewayError> {
        let response = self.get("/api/people")?;
        read_json_body(response)
    }

    /// Add a person, passing the body through unchanged.
    pub fn add_person(&self, body: Value) -> Result<Value, GatewayError> {
        self.post_json("/api/people", body)
    }

    /// Revoke a person's access.
    pub fn revoke_person(&self, email: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/revoke", encode_component(email));
        self.post_json(&path, json!({}))
    }

    /// Create or replace one invited person's invite link. The answer carries the URL and typed
    /// code once and never stores them in the book response again.
    pub fn create_invite_link(&self, email: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/invite", encode_component(email));
        self.post_json(&path, json!({}))
    }

    /// Create or replace one active person's reset link.
    pub fn create_reset_link(&self, email: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/reset", encode_component(email));
        self.post_json(&path, json!({}))
    }

    /// End every session belonging to one person, returning the book.
    pub fn revoke_person_sessions(&self, email: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/sessions/revoke", encode_component(email));
        self.post_json(&path, json!({}))
    }

    /// Restore a revoked person's access.
    pub fn restore_person(&self, email: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/restore", encode_component(email));
        self.post_json(&path, json!({}))
    }

    /// Replace the model allowlist for one person.
    pub fn set_person_models(&self, email: &str, models: &[String]) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/models", encode_component(email));
        self.post_json(&path, json!({"models": models}))
    }

    /// Allow or refuse a person making their own rooms.
    pub fn set_person_can_create(
        &self,
        email: &str,
        can_create: bool,
    ) -> Result<Value, GatewayError> {
        let path = format!("/api/people/{}/can_create", encode_component(email));
        self.post_json(&path, json!({"can_create": can_create}))
    }

    /// Read the gateway update status document.
    pub fn update_status(&self) -> Result<Value, GatewayError> {
        let response = self.get("/api/update/status")?;
        read_json_body(response)
    }

    /// Force the gateway to check for a newer release now.
    pub fn check_update(&self) -> Result<Value, GatewayError> {
        self.post_json("/api/update/check", json!({}))
    }

    /// Start installing a release. Omitted options are left out of the body.
    pub fn apply_update(
        &self,
        tag: Option<&str>,
        drain: Option<&str>,
        clean_vms: Option<bool>,
    ) -> Result<Value, GatewayError> {
        let mut body = serde_json::Map::new();
        if let Some(tag) = tag {
            body.insert("tag".to_string(), json!(tag));
        }
        if let Some(drain) = drain {
            body.insert("drain".to_string(), json!(drain));
        }
        if let Some(clean_vms) = clean_vms {
            body.insert("cleanVMs".to_string(), json!(clean_vms));
        }
        self.post_json("/api/update/apply", Value::Object(body))
    }

    /// Replace the running process with the swapped binary.
    pub fn restart_update(&self) -> Result<Value, GatewayError> {
        self.post_json("/api/update/restart", json!({}))
    }

    /// Roll back to the last good build.
    pub fn rollback_update(&self) -> Result<Value, GatewayError> {
        self.post_json("/api/update/rollback", json!({}))
    }

    /// Change the update channel and/or automatic check setting; None fields are omitted.
    pub fn set_update_settings(
        &self,
        channel: Option<&str>,
        auto_check: Option<bool>,
    ) -> Result<Value, GatewayError> {
        let mut body = serde_json::Map::new();
        if let Some(channel) = channel {
            body.insert("channel".to_string(), json!(channel));
        }
        if let Some(auto_check) = auto_check {
            body.insert("autoCheck".to_string(), json!(auto_check));
        }
        self.post_json("/api/update/settings", Value::Object(body))
    }

    /// Read the newest releases. The prerelease flag is sent only when asked for.
    pub fn update_releases(
        &self,
        include_prerelease: bool,
        limit: usize,
    ) -> Result<Value, GatewayError> {
        let mut query = vec![format!("limit={limit}")];
        if include_prerelease {
            query.push("prerelease=1".to_string());
        }
        let path = format!("/api/update/releases?{}", query.join("&"));
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Read one release by its tag.
    pub fn update_release(&self, tag: &str) -> Result<Value, GatewayError> {
        let path = format!("/api/update/releases/{}", encode_component(tag));
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Read the notes for several release tags in one request. No tags means no request.
    pub fn update_notes(&self, tags: &[String]) -> Result<Value, GatewayError> {
        if tags.is_empty() {
            return Ok(json!({"notes": {}}));
        }
        let path = format!(
            "/api/update/notes?tags={}",
            encode_component(&tags.join(","))
        );
        let response = self.get(&path)?;
        read_json_body(response)
    }

    /// Read one page of a conversation's entries. `before` is the entry id cursor; omitting it
    /// asks for the newest page. `limit` is sent as given; the shell applies the 50/100 bounds.
    pub fn entries(
        &self,
        workspace: &str,
        conversation: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Value, GatewayError> {
        let response = self.get(&entries_url(workspace, conversation, before, limit))?;
        read_json_body(response)
    }

    /// Open the workspace stream and return a handle whose reader thread forwards events. The
    /// caller can stop the handle; a reconnect opens a fresh stream after stopping the old one.
    pub fn open_stream(
        &self,
        workspace: &str,
        conversation: &str,
        lazy: bool,
    ) -> Result<StreamHandle, GatewayError> {
        let path = stream_url(workspace, conversation, lazy);
        let request = self.authorize(
            self.stream
                .get(self.url(&path))
                .header(ACCEPT, "text/event-stream"),
        )?;
        let response = request.send().map_err(GatewayError::Transport)?;
        let response = ensure_success(response)?;
        if is_html_response(&html_content_type(response.headers()), "") {
            return Err(gateway_down(response.status().as_u16()));
        }

        let cancel = Arc::new(AtomicBool::new(false));
        let thread_cancel = cancel.clone();
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let mut parser = SseParser::new();
            let reader = BufReader::new(response);
            for line in reader.lines() {
                if thread_cancel.load(Ordering::SeqCst) {
                    return;
                }
                match line {
                    Ok(line) => {
                        if let Some(event) = parser.feed_line(&line) {
                            if thread_cancel.load(Ordering::SeqCst) {
                                return;
                            }
                            if sender.send(StreamItem::Event(event)).is_err() {
                                return;
                            }
                        }
                    }
                    Err(error) => {
                        if !thread_cancel.load(Ordering::SeqCst) {
                            let _ = sender
                                .send(StreamItem::Error(format!("gateway stream failed: {error}")));
                        }
                        return;
                    }
                }
            }
            if thread_cancel.load(Ordering::SeqCst) {
                return;
            }
            if let Some(event) = parser.finish() {
                if sender.send(StreamItem::Event(event)).is_err() {
                    return;
                }
            }
            let _ = sender.send(StreamItem::Closed);
        });

        Ok(StreamHandle {
            control: StreamControl { cancel },
            events: receiver,
        })
    }

    /// Subscribe to the workspace stream and call `on_event` for each event until the stream
    /// closes. Event names are forwarded as the gateway wrote them (`state`, `frame`, `ping`).
    pub fn subscribe<F>(
        &self,
        workspace: &str,
        conversation: &str,
        lazy: bool,
        mut on_event: F,
    ) -> Result<(), GatewayError>
    where
        F: FnMut(Event),
    {
        let handle = self.open_stream(workspace, conversation, lazy)?;
        while let Some(item) = handle.next() {
            match item {
                StreamItem::Event(event) => on_event(event),
                StreamItem::Closed => break,
                StreamItem::Error(message) => return Err(GatewayError::Stream(message)),
            }
        }
        Ok(())
    }
}

/// The owner's cookie and person fields a successful claim returned. The cookie is a credential
/// and stays inside the shell; it is never serialized to the view or emitted in an event.
#[derive(Debug, Clone, PartialEq)]
pub struct ClaimResult {
    pub cookie: String,
    pub email: String,
    pub name: String,
    pub person: Value,
}

/// A fresh device session login: the session document the gateway returned and the raw token
/// from its Set-Cookie header. The cookie value is a credential and never reaches the view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionLogin {
    pub cookie: String,
    pub session: SessionInfo,
}

/// A newly created browser handoff: the public request id, the fixed gateway page fragment path
/// and its five-minute expiry. The verifier that matches it stays inside the shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandoffCreated {
    pub request_id: String,
    pub path: String,
    pub expires_at: String,
}

/// One desktop handoff poll answer: pending, approved with a fresh one-time code, or cancelled
/// by the person in the browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandoffPoll {
    Pending { expires_at: String },
    Approved { code: String, expires_at: String },
    Cancelled,
}

/// A fresh 32-byte base64url verifier for one desktop handoff.
pub fn new_handoff_verifier() -> Result<String, GatewayError> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|error| {
        GatewayError::Protocol(format!(
            "gateway: could not generate a desktop sign-in verifier: {error}"
        ))
    })?;
    Ok(base64url(&raw))
}

/// The at-rest and wire hash of a verifier: base64url without padding of SHA-256.
pub fn handoff_hash(verifier: &str) -> String {
    let digest = sha2::Sha256::digest(verifier.as_bytes());
    base64url(&digest)
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as u32;
        out.push(ALPHABET[(a >> 2) as usize] as char);
        match chunk.len() {
            1 => out.push(ALPHABET[((a & 0x03) << 4) as usize] as char),
            2 => {
                let b = chunk[1] as u32;
                out.push(ALPHABET[(((a & 0x03) << 4) | (b >> 4)) as usize] as char);
                out.push(ALPHABET[((b & 0x0f) << 2) as usize] as char);
            }
            _ => {
                let b = chunk[1] as u32;
                let c = chunk[2] as u32;
                out.push(ALPHABET[(((a & 0x03) << 4) | (b >> 4)) as usize] as char);
                out.push(ALPHABET[(((b & 0x0f) << 2) | (c >> 6)) as usize] as char);
                out.push(ALPHABET[(c & 0x3f) as usize] as char);
            }
        }
    }
    out
}

/// The browser URL for a created handoff: the gateway's own origin plus its fixed page path.
/// The path must match the request id so a gateway answer cannot turn this into an open redirect.
pub fn handoff_url(address: &str, created: &HandoffCreated) -> Result<String, GatewayError> {
    let base = normalize_address(address);
    if base.is_empty() {
        return Err(GatewayError::Protocol(
            "gateway: a desktop sign-in needs an address".to_string(),
        ));
    }
    if created.request_id.is_empty()
        || created.path != format!("/desktop/connect#{}", created.request_id)
    {
        return Err(GatewayError::Protocol(
            "gateway: desktop sign-in answer had an unexpected page path".to_string(),
        ));
    }
    Ok(format!("{base}{}", created.path))
}

/// Start a browser handoff without a credential. Only the verifier's hash is sent.
pub fn begin_handoff(
    address: &str,
    verifier_hash: &str,
    label: &str,
) -> Result<HandoffCreated, GatewayError> {
    let client = Client::anonymous(address);
    let request = client
        .http
        .post(client.url(HANDOFF_PATH))
        .json(&json!({"verifier_hash": verifier_hash, "label": label}));
    let response = request.send().map_err(GatewayError::Transport)?;
    let response = ensure_success(response)?;
    let raw = read_response_text(response)?;
    serde_json::from_str::<HandoffCreated>(&raw).map_err(|error| {
        GatewayError::Protocol(format!("gateway: handoff answer was not JSON: {error}"))
    })
}

#[derive(Deserialize)]
struct HandoffPollAnswer {
    status: String,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    expires_at: Option<String>,
}

/// Ask whether the person approved, cancelled or has not answered the browser handoff yet.
pub fn poll_handoff(
    address: &str,
    request_id: &str,
    verifier: &str,
) -> Result<HandoffPoll, GatewayError> {
    let client = Client::anonymous(address);
    let request = client
        .http
        .post(client.url(HANDOFF_POLL_PATH))
        .json(&json!({"request_id": request_id, "verifier": verifier}));
    let response = request.send().map_err(GatewayError::Transport)?;
    let response = ensure_success(response)?;
    let raw = read_response_text(response)?;
    let answer = serde_json::from_str::<HandoffPollAnswer>(&raw).map_err(|error| {
        GatewayError::Protocol(format!("gateway: handoff poll was not JSON: {error}"))
    })?;
    match answer.status.as_str() {
        "pending" => Ok(HandoffPoll::Pending {
            expires_at: answer.expires_at.unwrap_or_default(),
        }),
        "approved" => {
            let code = answer.code.unwrap_or_default();
            if code.is_empty() {
                return Err(GatewayError::Protocol(
                    "gateway: approved handoff answer had no code".to_string(),
                ));
            }
            Ok(HandoffPoll::Approved {
                code,
                expires_at: answer.expires_at.unwrap_or_default(),
            })
        }
        "cancelled" => Ok(HandoffPoll::Cancelled),
        other => Err(GatewayError::Protocol(format!(
            "gateway: unknown handoff status {other:?}"
        ))),
    }
}

/// Exchange the approved one-time code once for a normal desktop session cookie.
pub fn redeem_handoff(
    address: &str,
    request_id: &str,
    code: &str,
    verifier: &str,
) -> Result<SessionLogin, GatewayError> {
    login_request(
        address,
        HANDOFF_REDEEM_PATH,
        json!({"request_id": request_id, "code": code, "verifier": verifier}),
    )
}

/// Best-effort cancel of a pending handoff with its verifier.
pub fn cancel_handoff(address: &str, request_id: &str, verifier: &str) -> Result<(), GatewayError> {
    let client = Client::anonymous(address);
    let request = client
        .http
        .post(client.url(HANDOFF_CANCEL_PATH))
        .json(&json!({"request_id": request_id, "verifier": verifier}));
    let response = request.send().map_err(GatewayError::Transport)?;
    let _response = ensure_success(response)?;
    Ok(())
}

/// Probe the public session document without a credential. Setup mode answers `setup: true`.
pub fn probe_session(address: &str) -> Result<SessionInfo, GatewayError> {
    Client::anonymous(address).session()
}

/// Probe the public session document off the async runtime. Tauri runs async commands on
/// Tokio; `reqwest::blocking` builds and drops its own Tokio runtime, which panics in debug
/// builds with "Cannot drop a runtime in a context where blocking is not allowed" and leaves
/// the command unanswered when run inside a task.
pub async fn probe_session_async(address: &str) -> Result<SessionInfo, GatewayError> {
    let address = address.to_string();
    tokio::task::spawn_blocking(move || probe_session(&address))
        .await
        .map_err(|error| GatewayError::Protocol(format!("gateway: probe task failed: {error}")))?
}

fn login_request(address: &str, path: &str, body: Value) -> Result<SessionLogin, GatewayError> {
    let client = Client::anonymous(address);
    let request = client.authorize(client.http.post(client.url(path)).json(&body))?;
    let response = request.send().map_err(GatewayError::Transport)?;
    let response = ensure_success(response)?;
    let cookie = session_cookie(response.headers())?;
    let raw = read_response_text(response)?;
    let session = serde_json::from_str::<SessionInfo>(&raw).map_err(|error| {
        GatewayError::Protocol(format!("gateway: login response was not JSON: {error}"))
    })?;
    Ok(SessionLogin { cookie, session })
}

/// Sign in with email and password as a desktop device. The caller stores the returned session
/// cookie in the fresh keychain slot and sends it as the acornd_session cookie from then on.
pub fn login_password(
    address: &str,
    email: &str,
    password: &str,
    label: &str,
) -> Result<SessionLogin, GatewayError> {
    login_request(
        address,
        SESSION_PATH,
        json!({
            "email": email,
            "password": password,
            "client": DESKTOP_CLIENT,
            "label": label,
        }),
    )
}

/// Sign in with the install token as break-glass admin. The install token is exchanged for a
/// normal device session and is not stored; the returned session cookie is what the device keeps.
pub fn login_token(address: &str, token: &str, label: &str) -> Result<SessionLogin, GatewayError> {
    let token = token.trim();
    if token.is_empty() {
        return Err(GatewayError::NoToken);
    }
    login_request(
        address,
        SESSION_TOKEN_PATH,
        json!({
            "secret": token,
            "client": DESKTOP_CLIENT,
            "label": label,
        }),
    )
}

/// Redeem an invite or reset link on this device and receive its fresh session cookie.
pub fn redeem_link(
    address: &str,
    token: &str,
    password: &str,
    label: &str,
) -> Result<SessionLogin, GatewayError> {
    login_request(
        address,
        LINKS_REDEEM_PATH,
        json!({
            "token": token,
            "password": password,
            "client": DESKTOP_CLIENT,
            "label": label,
        }),
    )
}

/// Claim a fresh install with its setup code. Non-2xx answers keep the gateway's exact status and
/// sentence. A 2xx answer must carry the `acornd_session` cookie; the value is returned for the
/// shell to store in the keychain and never sent to the view.
pub fn claim_gateway(
    address: &str,
    code: &str,
    email: &str,
    name: &str,
    password: &str,
) -> Result<ClaimResult, GatewayError> {
    let label = default_label(address);
    claim_gateway_labeled(address, code, email, name, password, &label)
}

/// Claim a fresh install as a desktop device with an explicit gateway label.
pub fn claim_gateway_labeled(
    address: &str,
    code: &str,
    email: &str,
    name: &str,
    password: &str,
    label: &str,
) -> Result<ClaimResult, GatewayError> {
    let client = Client::anonymous(address);
    let body = json!({
        "code": code,
        "email": email,
        "name": name,
        "password": password,
        "client": DESKTOP_CLIENT,
        "label": label,
    });
    let request = client.authorize(client.http.post(client.url(SETUP_CLAIM_PATH)).json(&body))?;
    let response = request.send().map_err(GatewayError::Transport)?;
    let response = ensure_success(response)?;
    let cookie = session_cookie(response.headers())?;
    let raw = read_response_text(response)?;
    let person = serde_json::from_str::<Value>(&raw).map_err(|error| {
        GatewayError::Protocol(format!("gateway: claim response was not JSON: {error}"))
    })?;
    let person_email = person
        .get("email")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| email.trim().to_string());
    let person_name = person
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Ok(ClaimResult {
        cookie,
        email: person_email,
        name: person_name,
        person,
    })
}

fn session_cookie(headers: &reqwest::header::HeaderMap) -> Result<String, GatewayError> {
    let mut saw_empty = false;
    for header in headers.get_all(SET_COOKIE) {
        let Ok(text) = header.to_str() else {
            continue;
        };
        let first = text.split(';').next().unwrap_or("").trim();
        let Some((name, value)) = first.split_once('=') else {
            continue;
        };
        if name.trim() != SESSION_COOKIE {
            continue;
        }
        let value = value.trim();
        if value.is_empty() {
            saw_empty = true;
            continue;
        }
        return Ok(value.to_string());
    }
    if saw_empty {
        Err(GatewayError::Protocol(format!(
            "gateway: claim response set an empty {SESSION_COOKIE} cookie"
        )))
    } else {
        Err(GatewayError::Protocol(format!(
            "gateway: claim response did not set the {SESSION_COOKIE} cookie"
        )))
    }
}

/// One item from an open stream reader thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamItem {
    Event(Event),
    Error(String),
    Closed,
}

/// A cloneable cancel handle for a stream. Stopping sets a flag; the reader thread checks it
/// between lines (the gateway sends a ping every three seconds, so it leaves promptly).
#[derive(Debug, Clone)]
pub struct StreamControl {
    cancel: Arc<AtomicBool>,
}

impl StreamControl {
    pub fn stop(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    pub fn is_stopped(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
}

/// The receiving end of one SSE subscription. Dropping it also stops the reader thread.
pub struct StreamHandle {
    control: StreamControl,
    events: Receiver<StreamItem>,
}

impl StreamHandle {
    pub fn control(&self) -> StreamControl {
        self.control.clone()
    }

    pub fn stop(&self) {
        self.control.stop();
    }

    pub fn is_stopped(&self) -> bool {
        self.control.is_stopped()
    }

    pub fn next(&self) -> Option<StreamItem> {
        self.events.recv().ok()
    }

    pub fn next_timeout(&self, timeout: Duration) -> Result<StreamItem, RecvTimeoutError> {
        self.events.recv_timeout(timeout)
    }
}

impl Drop for StreamHandle {
    fn drop(&mut self) {
        self.control.stop();
    }
}

struct UploadReader {
    inner: Box<dyn Read + Send>,
    cancel: CancelToken,
    overflow: Arc<AtomicBool>,
    read: u64,
}

impl Read for UploadReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                UPLOAD_CANCELLED,
            ));
        }
        if buf.is_empty() {
            return Ok(0);
        }
        let remaining = MAX_ATTACHMENT_BYTES.saturating_sub(self.read) + 1;
        let limit = buf
            .len()
            .min(usize::try_from(remaining).unwrap_or(usize::MAX));
        let count = self.inner.read(&mut buf[..limit])?;
        self.read += count as u64;
        if self.read > MAX_ATTACHMENT_BYTES {
            self.overflow.store(true, Ordering::SeqCst);
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                ATTACHMENT_TOO_LARGE,
            ));
        }
        Ok(count)
    }
}

/// Normalise an install address: trim, add `http://` when no scheme was given, and drop a
/// trailing slash. An empty address stays empty.
pub fn normalize_address(address: &str) -> String {
    let trimmed = address.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    with_scheme.trim_end_matches('/').to_string()
}

fn default_label(address: &str) -> String {
    let normalized = normalize_address(address);
    let Ok(url) = reqwest::Url::parse(&normalized) else {
        return normalized;
    };
    let Some(host) = url.host_str().filter(|host| !host.is_empty()) else {
        return "gateway".to_string();
    };
    if host.chars().next().is_some_and(|ch| ch.is_ascii_digit()) {
        return host.to_string();
    }
    host.split('.')
        .next()
        .filter(|part| !part.is_empty())
        .unwrap_or(host)
        .to_string()
}

pub fn workspace_state_path(workspace: &str) -> String {
    format!(
        "/api/workspaces/{}/state",
        encode_component(default_workspace(workspace))
    )
}

pub fn workspace_status_path(workspace: &str) -> String {
    format!(
        "/api/workspaces/{}/status",
        encode_component(default_workspace(workspace))
    )
}

/// The entries page route assumed from `docs/desktop-plan.md`. If the protocol lands a
/// different path, change it here and in `entries_url`.
pub fn entries_path(workspace: &str, conversation: &str) -> String {
    format!(
        "/api/workspaces/{}/conversations/{}/entries",
        encode_component(default_workspace(workspace)),
        encode_component(conversation)
    )
}

pub fn stream_path(workspace: &str) -> String {
    format!(
        "/api/workspaces/{}/stream",
        encode_component(default_workspace(workspace))
    )
}

fn workspace_scoped_path(workspace: &str, suffix: &str) -> String {
    format!(
        "/api/workspaces/{}/{}",
        encode_component(default_workspace(workspace)),
        suffix
    )
}

fn conversation_scoped_path(workspace: &str, conversation: &str, suffix: &str) -> String {
    format!(
        "/api/workspaces/{}/conversations/{}/{}",
        encode_component(default_workspace(workspace)),
        encode_component(conversation),
        suffix
    )
}

fn entries_url(workspace: &str, conversation: &str, before: Option<&str>, limit: usize) -> String {
    let mut url = entries_path(workspace, conversation);
    let mut query = Vec::new();
    if let Some(before) = before.filter(|value| !value.is_empty()) {
        query.push(format!("before={}", encode_component(before)));
    }
    query.push(format!("limit={limit}"));
    url.push('?');
    url.push_str(&query.join("&"));
    url
}

fn stream_url(workspace: &str, conversation: &str, lazy: bool) -> String {
    let mut url = stream_path(workspace);
    let mut query = Vec::new();
    if !conversation.is_empty() {
        query.push(format!("conversation={}", encode_component(conversation)));
    }
    if lazy {
        query.push(STREAM_LAZY_QUERY.to_string());
    }
    if !query.is_empty() {
        url.push('?');
        url.push_str(&query.join("&"));
    }
    url
}

fn default_workspace(workspace: &str) -> &str {
    if workspace.is_empty() {
        "personal"
    } else {
        workspace
    }
}

const SECRET_SCOPE_ERROR: &str = "scope must be global or workspace";

fn secret_path(workspace: &str, scope: &str, suffix: &str) -> Result<String, GatewayError> {
    match scope {
        "global" => Ok(format!("/api/secrets{suffix}")),
        "workspace" => Ok(workspace_scoped_path(
            workspace,
            &format!("secrets{suffix}"),
        )),
        _ => Err(GatewayError::Protocol(SECRET_SCOPE_ERROR.to_string())),
    }
}

fn support_filename(headers: &reqwest::header::HeaderMap, workspace: &str) -> String {
    headers
        .get(CONTENT_DISPOSITION)
        .and_then(|value| value.to_str().ok())
        .and_then(content_disposition_filename)
        .unwrap_or_else(|| format!("acornd-support-{}.tar.gz", default_workspace(workspace)))
}

fn content_disposition_filename(header: &str) -> Option<String> {
    for part in header.split(';') {
        let Some((key, value)) = part.trim().split_once('=') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("filename") {
            continue;
        }
        let value = value.trim();
        let raw = if let Some(rest) = value.strip_prefix('"') {
            let mut out = String::new();
            let mut chars = rest.chars();
            while let Some(ch) = chars.next() {
                match ch {
                    '"' => break,
                    '\\' => {
                        if let Some(next) = chars.next() {
                            out.push(next);
                        }
                    }
                    _ => out.push(ch),
                }
            }
            out
        } else {
            value.to_string()
        };
        if let Some(name) = sanitize_filename(&raw) {
            return Some(name);
        }
    }
    None
}

fn sanitize_filename(value: &str) -> Option<String> {
    let name = value.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if name.is_empty() || name == "." || name == ".." {
        None
    } else {
        Some(name.to_string())
    }
}

fn ensure_success(response: Response) -> Result<Response, GatewayError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let content_type = html_content_type(response.headers());
    let raw = response.text().unwrap_or_default().trim().to_string();
    if is_html_response(&content_type, &raw) || (status.is_server_error() && raw.is_empty()) {
        return Err(gateway_down(status.as_u16()));
    }
    let (code, message) = parse_error_body(&raw);
    Err(GatewayError::Status(HttpError {
        status: status.as_u16(),
        code,
        message,
    }))
}

fn html_content_type(headers: &reqwest::header::HeaderMap) -> String {
    headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// A proxy answer (Cloudflare, nginx) is an HTML document rather than a gateway sentence.
fn is_html_response(content_type: &str, raw: &str) -> bool {
    if content_type.contains("text/html") || content_type.contains("application/xhtml+xml") {
        return true;
    }
    let start = raw.trim_start().to_ascii_lowercase();
    start.starts_with("<!doctype html") || start.starts_with("<html")
}

fn gateway_down(status: u16) -> GatewayError {
    GatewayError::Status(HttpError {
        status,
        code: Some(GATEWAY_DOWN_CODE.to_string()),
        message: GATEWAY_DOWN_MESSAGE.to_string(),
    })
}

fn read_response_text(response: Response) -> Result<String, GatewayError> {
    let status = response.status().as_u16();
    let content_type = html_content_type(response.headers());
    let raw = response.text().map_err(GatewayError::Transport)?;
    if is_html_response(&content_type, &raw) {
        return Err(gateway_down(status));
    }
    Ok(raw)
}

fn read_json_body<T: DeserializeOwned>(response: Response) -> Result<T, GatewayError> {
    let raw = read_response_text(response)?;
    serde_json::from_str::<T>(&raw)
        .map_err(|error| GatewayError::Protocol(format!("gateway: response was not JSON: {error}")))
}

/// Parse a JSON refusal body carrying `{"error":"code","message":"sentence"}`. Plain text and
/// malformed bodies keep their raw sentence and no code.
fn parse_error_body(raw: &str) -> (Option<String>, String) {
    if raw.starts_with('{') {
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) {
            let error = map
                .get("error")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let message = map
                .get("message")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            if let Some(error) = error {
                let sentence = message.unwrap_or(error).to_string();
                return (Some(error.to_string()), sentence);
            }
            if let Some(message) = message {
                return (None, message.to_string());
            }
        }
    }
    (None, raw.to_string())
}

fn encode_component(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

struct SseParser {
    name: String,
    data: Vec<String>,
}

impl SseParser {
    fn new() -> Self {
        Self {
            name: String::new(),
            data: Vec::new(),
        }
    }

    fn feed_line(&mut self, line: &str) -> Option<Event> {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.is_empty() {
            return self.take();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => self.name = value.to_string(),
            "data" => self.data.push(value.to_string()),
            _ => {}
        }
        None
    }

    fn take(&mut self) -> Option<Event> {
        if self.name.is_empty() && self.data.is_empty() {
            return None;
        }
        let name = if self.name.is_empty() {
            "message".to_string()
        } else {
            std::mem::take(&mut self.name)
        };
        let event = Event {
            name,
            data: self.data.join("\n"),
        };
        self.name.clear();
        self.data.clear();
        Some(event)
    }

    fn finish(&mut self) -> Option<Event> {
        self.take()
    }
}

/// Parse a text/event-stream into events. Comments and `retry:` lines are skipped, and multi-line
/// `data:` fields join with a newline.
pub fn read_sse<R: BufRead>(reader: R) -> Vec<Event> {
    let mut events = Vec::new();
    let mut parser = SseParser::new();
    for line in reader.lines().map_while(Result::ok) {
        if let Some(event) = parser.feed_line(&line) {
            events.push(event);
        }
    }
    if let Some(event) = parser.finish() {
        events.push(event);
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_disposition_filename_reads_quoted_and_unquoted_names() {
        assert_eq!(
            content_disposition_filename(
                "attachment; filename=\"acornd-support-site-20261217-120000.tar.gz\""
            )
            .as_deref(),
            Some("acornd-support-site-20261217-120000.tar.gz")
        );
        assert_eq!(
            content_disposition_filename("attachment; filename=report.tar.gz").as_deref(),
            Some("report.tar.gz")
        );
        assert_eq!(
            content_disposition_filename("attachment; filename=\"../../evil.tar.gz\"").as_deref(),
            Some("evil.tar.gz")
        );
        assert_eq!(
            content_disposition_filename("attachment; filename=\"\""),
            None
        );
        assert_eq!(content_disposition_filename("attachment"), None);
    }

    #[test]
    fn upload_reader_stops_at_the_cap_and_cancellation() {
        let mut at_cap = UploadReader {
            inner: Box::new(std::io::Cursor::new(b"x".to_vec())),
            cancel: CancelToken::new(),
            overflow: Arc::new(AtomicBool::new(false)),
            read: MAX_ATTACHMENT_BYTES,
        };
        let mut buf = [0u8; 8];
        let error = at_cap.read(&mut buf).expect_err("over cap");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
        assert!(at_cap.overflow.load(Ordering::SeqCst));

        let cancel = CancelToken::new();
        let mut cancelled = UploadReader {
            inner: Box::new(std::io::Cursor::new(b"x".to_vec())),
            cancel: cancel.clone(),
            overflow: Arc::new(AtomicBool::new(false)),
            read: 0,
        };
        cancel.cancel();
        let error = cancelled.read(&mut buf).expect_err("cancelled");
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
    }

    #[test]
    fn support_filename_uses_the_header_or_the_workspace_fallback() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(
            support_filename(&headers, "team room"),
            "acornd-support-team room.tar.gz"
        );
        headers.insert(
            CONTENT_DISPOSITION,
            reqwest::header::HeaderValue::from_static(
                "attachment; filename=\"acornd-support-site-20261217-120000.tar.gz\"",
            ),
        );
        assert_eq!(
            support_filename(&headers, "site"),
            "acornd-support-site-20261217-120000.tar.gz"
        );
    }
}
