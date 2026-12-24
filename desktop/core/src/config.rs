//! The saved gateway list in the app config folder. Tokens never live here: each gateway's
//! secret is looked up in the credential store by id.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// The config file inside the app's config folder.
pub const CONFIG_FILE_NAME: &str = "gateways.json";

/// Legacy saved credential kind: old files may say Token (or omit it) and newer writes use the
/// device session Cookie. It is persisted for compatibility, never the secret itself, and the
/// shell always sends the stored session token as the acornd_session cookie.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CredentialKind {
    #[default]
    Token,
    Cookie,
}

impl CredentialKind {
    pub fn is_token(&self) -> bool {
        matches!(self, CredentialKind::Token)
    }
}

/// One saved gateway's non-secret fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedGateway {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub address: String,
    // Older files have no credential field and mean a bearer install token.
    #[serde(default, skip_serializing_if = "CredentialKind::is_token")]
    pub credential: CredentialKind,
}

impl SavedGateway {
    pub fn name(&self) -> String {
        self.label.clone().unwrap_or_else(|| self.address.clone())
    }
}

/// The JSON document persisted in the config folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GatewayConfig {
    #[serde(default)]
    pub gateways: Vec<SavedGateway>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_id: Option<String>,
}

impl GatewayConfig {
    /// The active gateway, or the first saved one when an older file has no active id.
    pub fn active(&self) -> Option<&SavedGateway> {
        if let Some(id) = &self.active_id {
            if let Some(gateway) = self.gateways.iter().find(|gateway| &gateway.id == id) {
                return Some(gateway);
            }
        }
        self.gateways.first()
    }
}

/// Where the saved gateway list is read and written.
pub trait ConfigStore: Send + Sync {
    fn load(&self) -> Result<GatewayConfig, String>;
    fn save(&self, config: &GatewayConfig) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

/// JSON file at a caller-supplied path, normally the app config folder.
#[derive(Debug, Clone)]
pub struct FileConfigStore {
    path: PathBuf,
}

impl FileConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl ConfigStore for FileConfigStore {
    fn load(&self) -> Result<GatewayConfig, String> {
        match fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str(&text)
                .map_err(|error| format!("cannot read {}: {error}", self.path.display())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(GatewayConfig::default())
            }
            Err(error) => Err(format!("cannot read {}: {error}", self.path.display())),
        }
    }

    fn save(&self, config: &GatewayConfig) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
        }
        let text = serde_json::to_string_pretty(config)
            .map_err(|error| format!("cannot write {}: {error}", self.path.display()))?;
        let mut temporary = self.path.clone().into_os_string();
        temporary.push(".tmp");
        let temporary = PathBuf::from(temporary);
        fs::write(&temporary, text.as_bytes())
            .map_err(|error| format!("cannot write {}: {error}", temporary.display()))?;
        if let Err(error) = fs::rename(&temporary, &self.path) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("cannot write {}: {error}", self.path.display()));
        }
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("cannot remove {}: {error}", self.path.display())),
        }
    }
}

/// In-memory config store for tests of the shell service.
#[derive(Clone, Default)]
pub struct MemoryConfigStore {
    config: Arc<Mutex<GatewayConfig>>,
}

impl MemoryConfigStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GatewayConfig> {
        self.config
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl ConfigStore for MemoryConfigStore {
    fn load(&self) -> Result<GatewayConfig, String> {
        Ok(self.lock().clone())
    }

    fn save(&self, config: &GatewayConfig) -> Result<(), String> {
        *self.lock() = config.clone();
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        *self.lock() = GatewayConfig::default();
        Ok(())
    }
}
