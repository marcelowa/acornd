//! The desktop install's gateway list and credential survive a full restart on disk, and the
//! clearing actions remove them from disk. No secret is written to the config file.

mod support;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use acornd_core::config::{ConfigStore, CredentialKind, FileConfigStore, CONFIG_FILE_NAME};
use acornd_core::credentials::{CredentialStore, SecretCredentialStore, SecretStore};
use acornd_core::shell::{GatewayService, GatewayState};
use serde_json::{Map, Value};
use support::{FakeGateway, Reply, TempDir};

/// A file-backed SecretStore standing in for the OS keychain across a process restart.
#[derive(Clone)]
struct FileSecretStore {
    path: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl FileSecretStore {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Arc::new(Mutex::new(())),
        }
    }

    fn read(&self) -> Result<Map<String, Value>, String> {
        match fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str::<Map<String, Value>>(&text)
                .map_err(|error| format!("secrets: {error}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
            Err(error) => Err(format!("secrets: {error}")),
        }
    }

    fn write(&self, entries: &Map<String, Value>) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("secrets: {error}"))?;
        }
        let text = serde_json::to_string(entries).map_err(|error| format!("secrets: {error}"))?;
        fs::write(&self.path, text).map_err(|error| format!("secrets: {error}"))
    }
}

impl SecretStore for FileSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        let _guard = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(self
            .read()?
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string))
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut entries = self.read()?;
        entries.insert(key.to_string(), Value::String(value.to_string()));
        self.write(&entries)
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut entries = self.read()?;
        if entries.remove(key).is_some() {
            self.write(&entries)?;
        }
        Ok(())
    }
}

fn cookie_gateway(cookie: &'static str, email: &'static str) -> FakeGateway {
    FakeGateway::start(move |request| {
        let sent = request.header("cookie").unwrap_or_default();
        let signed_in = sent == format!("acornd_session={cookie}");
        match (request.method(), request.target(), signed_in) {
            ("GET", "/api/session", true) => Reply::json(
                "200 OK",
                &format!(
                    r#"{{"setup":false,"owner":"{email}","email":"{email}","signedIn":true}}"#
                ),
            ),
            ("GET", "/api/workspaces", true) => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            ("GET", "/api/workspaces/personal/state", true) => {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            ("DELETE", "/api/session", true) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"","email":"","signedIn":false}"#,
            ),
            ("DELETE", "/api/session", false) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"","email":"","signedIn":false}"#,
            ),
            _ => Reply::text("401 Unauthorized", "sign in with this install's token"),
        }
    })
}

fn service_at(dir: &Path) -> GatewayService {
    GatewayService::new(
        FileConfigStore::new(dir.join(CONFIG_FILE_NAME)),
        SecretCredentialStore::with_secrets(FileSecretStore::new(dir.join("keychain.json"))),
    )
}

#[test]
fn saved_cookie_gateway_restores_after_restart_and_forget_clears_it() {
    let cookie = "signed-session-cookie";
    let email = "owner@example.com";
    let gateway = cookie_gateway(cookie, email);
    let temp = TempDir::new("acornd-desktop-persist");
    let dir = temp.path();

    // Seed the app config folder as a claimed desktop install leaves it before exit.
    let credentials =
        SecretCredentialStore::with_secrets(FileSecretStore::new(dir.join("keychain.json")));
    credentials
        .set_token("owner", cookie)
        .expect("store cookie");
    let config = FileConfigStore::new(dir.join(CONFIG_FILE_NAME));
    config
        .save(&acornd_core::config::GatewayConfig {
            gateways: vec![acornd_core::config::SavedGateway {
                id: "owner".to_string(),
                label: Some("Owner".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("owner".to_string()),
        })
        .expect("save gateway");

    let restarted = service_at(dir);
    let restored = restarted
        .restore()
        .expect("restore")
        .expect("saved gateway");
    assert_eq!(restored.id, "owner");
    assert_eq!(restored.address, gateway.address);
    assert_eq!(restored.email, email);
    let store = restarted.gateways_state().expect("store");
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "owner")
            .map(|gateway| gateway.state),
        Some(GatewayState::Connected)
    );
    assert_eq!(
        restarted.load_workspace("personal").expect("state")["workerUp"],
        true
    );

    // Sign out clears the stored credential but keeps the saved address for re-sign-in.
    let signed_out = restarted.sign_out().expect("sign out");
    assert!(!signed_out.signed_in);
    assert!(restarted.restore().is_err());
    let config = FileConfigStore::new(dir.join(CONFIG_FILE_NAME));
    assert_eq!(config.load().expect("config").gateways.len(), 1);

    // Forget removes the saved gateway and its credential from disk.
    restarted.forget_gateway("owner").expect("forget");
    assert!(FileConfigStore::new(dir.join(CONFIG_FILE_NAME))
        .load()
        .expect("config")
        .gateways
        .is_empty());
    assert_eq!(
        SecretCredentialStore::with_secrets(FileSecretStore::new(dir.join("keychain.json")))
            .get_token("owner")
            .expect("token"),
        None
    );
    let text = fs::read_to_string(dir.join(CONFIG_FILE_NAME)).expect("read config");
    assert!(!text.contains(cookie), "config leaked cookie: {text}");
}
