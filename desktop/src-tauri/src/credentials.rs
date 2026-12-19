//! macOS Keychain (and the other native stores keyring supports) for install tokens.
//!
//! The config file only holds gateway ids, labels and addresses. Every token is read from and
//! written to the OS credential store under the gateway id, and never leaves this module as
//! part of a command result.

use acornd_core::credentials::CredentialStore;
use keyring::{Entry, Error};

/// Keychain service name under which gateway tokens are stored.
pub const KEYCHAIN_SERVICE: &str = "dev.acornd.console";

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
