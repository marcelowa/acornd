//! Secret store used by the generic `secret_store_*` commands. Gateway credentials keep using
//! their own host credential store; this one keeps a separate key namespace for the view.

#[cfg(desktop)]
use acornd_core::credentials::SecretStore;

/// Prefix that keeps view secrets apart from gateway install tokens in the same keychain.
pub const SECRET_KEY_PREFIX: &str = "secret:";

/// Builds the store key from the view's key and refuses empty or oversized names.
pub fn secret_store_key(key: &str) -> Result<String, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("secret store: a key is required".to_string());
    }
    if key.len() > 200 {
        return Err("secret store: the key is too long".to_string());
    }
    Ok(format!("{SECRET_KEY_PREFIX}{key}"))
}

#[cfg(desktop)]
pub struct KeyringSecretStore {
    service: String,
}

#[cfg(desktop)]
impl KeyringSecretStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, key).map_err(|error| format!("keychain: {error}"))
    }
}

#[cfg(desktop)]
impl SecretStore for KeyringSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        let entry = self.entry(key)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.entry(key)?
            .set_password(value)
            .map_err(|error| format!("keychain: {error}"))
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match self.entry(key)?.delete_credential() {
            Ok(()) => Ok(()),
            Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }
}
