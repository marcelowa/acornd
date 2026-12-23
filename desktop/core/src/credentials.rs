//! Where one saved gateway's device session token lives. The shell only sees this trait, so tests
//! use memory and the app puts the real secret in the OS keychain.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The fresh key prefix for desktop session tokens. Unsigned builds stored the install token under
/// `gateway:<id>`; that item is never read or deleted, because reading it triggers a macOS
/// keychain password prompt after code signing changed (slice 6b).
pub const SESSION_SECRET_NAMESPACE: &str = "session";

/// The store key for one saved gateway's desktop session token.
pub fn session_secret_key(gateway_id: &str) -> String {
    format!("{SESSION_SECRET_NAMESPACE}:{gateway_id}")
}

/// Host-agnostic secret storage. Each platform adapter maps one key to its native store; errors
/// are plain sentences for the person at the console.
pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

/// In-memory secret store for tests and for a shell without a native store.
#[derive(Clone, Default)]
pub struct MemorySecretStore {
    secrets: Arc<Mutex<HashMap<String, String>>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.secrets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        Ok(self.lock().get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.lock().insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        self.lock().remove(key);
        Ok(())
    }
}

/// Store one device session token per saved gateway id. Errors are sentences for the person at
/// the console, never a silent miss.
pub trait CredentialStore: Send + Sync {
    fn get_token(&self, gateway_id: &str) -> Result<Option<String>, String>;
    fn set_token(&self, gateway_id: &str, token: &str) -> Result<(), String>;
    fn delete_token(&self, gateway_id: &str) -> Result<(), String>;
}

/// Maps gateway ids onto namespaced keys in any host secret store, so the shell does not know
/// which platform store backs it.
#[derive(Clone, Default)]
pub struct SecretCredentialStore<S> {
    secrets: S,
}

impl<S: SecretStore + Default> SecretCredentialStore<S> {
    pub fn new() -> Self {
        Self::default()
    }
}

impl<S: SecretStore> SecretCredentialStore<S> {
    pub fn with_secrets(secrets: S) -> Self {
        Self { secrets }
    }
}

impl<S: SecretStore> CredentialStore for SecretCredentialStore<S> {
    fn get_token(&self, gateway_id: &str) -> Result<Option<String>, String> {
        self.secrets.get(&session_secret_key(gateway_id))
    }

    fn set_token(&self, gateway_id: &str, token: &str) -> Result<(), String> {
        self.secrets.set(&session_secret_key(gateway_id), token)
    }

    fn delete_token(&self, gateway_id: &str) -> Result<(), String> {
        self.secrets.delete(&session_secret_key(gateway_id))
    }
}

/// In-memory credential store for tests and for a shell without a keychain.
pub type MemoryCredentialStore = SecretCredentialStore<MemorySecretStore>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_secret_store_sets_overwrites_and_deletes_keys() {
        let store = MemorySecretStore::new();
        assert_eq!(store.get("other:key").unwrap(), None);
        store.set("other:key", "one").unwrap();
        assert_eq!(store.get("other:key").unwrap(), Some("one".to_string()));
        store.set("other:key", "two").unwrap();
        assert_eq!(store.get("other:key").unwrap(), Some("two".to_string()));
        store.delete("other:key").unwrap();
        assert_eq!(store.get("other:key").unwrap(), None);
        store.delete("other:key").unwrap();
    }

    #[test]
    fn session_secret_key_uses_the_fresh_namespace() {
        assert_eq!(session_secret_key("alpha"), "session:alpha");
        assert_ne!(session_secret_key("alpha"), "alpha");
        assert_ne!(session_secret_key("alpha"), "gateway:alpha");
        assert_ne!(session_secret_key("alpha"), session_secret_key("beta"));
    }

    #[test]
    fn credential_store_bridges_to_secret_store_keys() {
        let secrets = MemorySecretStore::new();
        let credentials = SecretCredentialStore::with_secrets(secrets.clone());
        secrets.set("other:key", "keep").unwrap();

        assert_eq!(credentials.get_token("alpha").unwrap(), None);
        credentials.set_token("alpha", "token-a").unwrap();
        assert_eq!(
            credentials.get_token("alpha").unwrap(),
            Some("token-a".to_string())
        );
        assert_eq!(
            secrets.get(&session_secret_key("alpha")).unwrap(),
            Some("token-a".to_string())
        );
        assert_eq!(secrets.get("other:key").unwrap(), Some("keep".to_string()));

        credentials.delete_token("alpha").unwrap();
        assert_eq!(credentials.get_token("alpha").unwrap(), None);
        assert_eq!(secrets.get("other:key").unwrap(), Some("keep".to_string()));
    }

    #[test]
    fn memory_credential_store_uses_the_secret_store_boundary() {
        let credentials = MemoryCredentialStore::new();
        credentials.set_token("alpha", "token-a").unwrap();
        assert_eq!(
            credentials.get_token("alpha").unwrap(),
            Some("token-a".to_string())
        );
        credentials.delete_token("alpha").unwrap();
        assert_eq!(credentials.get_token("alpha").unwrap(), None);
    }

    struct FailingSecretStore;

    impl SecretStore for FailingSecretStore {
        fn get(&self, _key: &str) -> Result<Option<String>, String> {
            Err("keychain: the store is locked".to_string())
        }

        fn set(&self, _key: &str, _value: &str) -> Result<(), String> {
            Err("keychain: the store is locked".to_string())
        }

        fn delete(&self, _key: &str) -> Result<(), String> {
            Err("keychain: the store is locked".to_string())
        }
    }

    #[test]
    fn credential_store_keeps_adapter_error_sentences() {
        let credentials = SecretCredentialStore::with_secrets(FailingSecretStore);
        let sentence = "keychain: the store is locked";
        assert_eq!(credentials.get_token("alpha"), Err(sentence.to_string()));
        assert_eq!(
            credentials.set_token("alpha", "token"),
            Err(sentence.to_string())
        );
        assert_eq!(credentials.delete_token("alpha"), Err(sentence.to_string()));
    }
}
