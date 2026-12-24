//! macOS Keychain (and the other native stores keyring supports) for desktop device-session
//! tokens. The core keys them under `session:<gateway id>`, and this store puts them in the
//! fresh `dev.acornd.console.session` service. Old unsigned builds stored install tokens under
//! service `dev.acornd.console` account `gateway:<id>`; those items are never read or deleted on
//! launch because an unsigned-to-signed change would trigger the macOS keychain prompt.

use acornd_core::credentials::CredentialStore;
use keyring::{Entry, Error};

/// Keychain service for the view's generic `secret_store_*` entries. Kept unchanged so existing
/// view secrets are not stranded.
pub const KEYCHAIN_SERVICE: &str = "dev.acornd.console";
/// Keychain service for the per-gateway desktop session token (fresh slot, slice 6b).
pub const SESSION_KEYCHAIN_SERVICE: &str = "dev.acornd.console.session";

pub struct KeyringCredentialStore {
    service: String,
}

impl KeyringCredentialStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, gateway_id: &str) -> Result<Entry, String> {
        Entry::new(&self.service, gateway_id).map_err(|error| format!("keychain: {error}"))
    }
}

impl CredentialStore for KeyringCredentialStore {
    fn get_token(&self, gateway_id: &str) -> Result<Option<String>, String> {
        let entry = self.entry(gateway_id)?;
        match entry.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(error) if matches!(error, Error::NoEntry) => Ok(None),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }

    fn set_token(&self, gateway_id: &str, token: &str) -> Result<(), String> {
        let entry = self.entry(gateway_id)?;
        entry
            .set_password(token)
            .map_err(|error| format!("keychain: {error}"))
    }

    fn delete_token(&self, gateway_id: &str) -> Result<(), String> {
        let entry = self.entry(gateway_id)?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(error) if matches!(error, Error::NoEntry) => Ok(()),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }
}
