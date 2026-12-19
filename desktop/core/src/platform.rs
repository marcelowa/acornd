//! Host capabilities shared with the view, so features check what the host supports instead of
//! branching on platform names.

use serde::Serialize;

/// The host that owns this app instance. The web host runs in a browser and reads no capability
/// record from this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Host {
    Desktop,
    Mobile,
}

/// Where the host keeps gateway credentials.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SecureStore {
    Keychain,
    CredentialManager,
    SecretService,
    AndroidKeystore,
}

/// Serialized for the view with camelCase keys. Each flag says whether a feature can use the
/// native facility on this host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilities {
    pub host: Host,
    pub native_windows: bool,
    pub multi_gateway: bool,
    pub shortcuts: bool,
    pub tray: bool,
    pub native_file_picker: bool,
    pub share_sheet: bool,
    pub push: bool,
    pub background_streams: bool,
    pub secure_store: SecureStore,
}

/// Capabilities of the Tauri desktop shell.
pub fn desktop_capabilities() -> HostCapabilities {
    HostCapabilities {
        host: Host::Desktop,
        native_windows: true,
        multi_gateway: true,
        shortcuts: true,
        tray: true,
        native_file_picker: true,
        share_sheet: false,
        push: false,
        background_streams: true,
        secure_store: secure_store_for_os(std::env::consts::OS),
    }
}

/// Capabilities of the Tauri mobile shell. iOS uses the Keychain and Android uses the Android
/// Keystore.
pub fn mobile_capabilities() -> HostCapabilities {
    mobile_capabilities_for_os(std::env::consts::OS)
}

fn mobile_capabilities_for_os(os: &str) -> HostCapabilities {
    HostCapabilities {
        host: Host::Mobile,
        native_windows: false,
        multi_gateway: true,
        shortcuts: false,
        tray: false,
        native_file_picker: true,
        share_sheet: true,
        push: false,
        background_streams: false,
        secure_store: secure_store_for_mobile_os(os),
    }
}

fn secure_store_for_os(os: &str) -> SecureStore {
    match os {
        "macos" => SecureStore::Keychain,
        "windows" => SecureStore::CredentialManager,
        _ => SecureStore::SecretService,
    }
}

fn secure_store_for_mobile_os(os: &str) -> SecureStore {
    match os {
        "android" => SecureStore::AndroidKeystore,
        _ => SecureStore::Keychain,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_capabilities_serialize_exact_contract() {
        let capabilities = HostCapabilities {
            host: Host::Desktop,
            native_windows: true,
            multi_gateway: true,
            shortcuts: true,
            tray: true,
            native_file_picker: true,
            share_sheet: false,
            push: false,
            background_streams: true,
            secure_store: SecureStore::SecretService,
        };
        assert_eq!(
            serde_json::to_string(&capabilities).unwrap(),
            r#"{"host":"desktop","nativeWindows":true,"multiGateway":true,"shortcuts":true,"tray":true,"nativeFilePicker":true,"shareSheet":false,"push":false,"backgroundStreams":true,"secureStore":"secret-service"}"#
        );
    }

    #[test]
    fn desktop_capabilities_report_desktop_flags() {
        let capabilities = desktop_capabilities();
        assert_eq!(capabilities.host, Host::Desktop);
        assert!(capabilities.native_windows);
        assert!(capabilities.multi_gateway);
        assert!(capabilities.shortcuts);
        assert!(capabilities.tray);
        assert!(capabilities.native_file_picker);
        assert!(!capabilities.share_sheet);
        assert!(!capabilities.push);
        assert!(capabilities.background_streams);
        let expected_store = match std::env::consts::OS {
            "macos" => SecureStore::Keychain,
            "windows" => SecureStore::CredentialManager,
            _ => SecureStore::SecretService,
        };
        assert_eq!(capabilities.secure_store, expected_store);
    }

    #[test]
    fn mobile_capabilities_report_mobile_flags_and_store_per_os() {
        let cases = [
            ("ios", SecureStore::Keychain),
            ("android", SecureStore::AndroidKeystore),
        ];
        for (os, store) in cases {
            let capabilities = mobile_capabilities_for_os(os);
            assert_eq!(capabilities.host, Host::Mobile, "{os}");
            assert!(!capabilities.native_windows, "{os}");
            assert!(capabilities.multi_gateway, "{os}");
            assert!(!capabilities.shortcuts, "{os}");
            assert!(!capabilities.tray, "{os}");
            assert!(capabilities.native_file_picker, "{os}");
            assert!(capabilities.share_sheet, "{os}");
            assert!(!capabilities.push, "{os}");
            assert!(!capabilities.background_streams, "{os}");
            assert_eq!(capabilities.secure_store, store, "{os}");
        }
    }

    #[test]
    fn mobile_capabilities_serialize_exact_contract() {
        let android = mobile_capabilities_for_os("android");
        assert_eq!(
            serde_json::to_string(&android).unwrap(),
            r#"{"host":"mobile","nativeWindows":false,"multiGateway":true,"shortcuts":false,"tray":false,"nativeFilePicker":true,"shareSheet":true,"push":false,"backgroundStreams":false,"secureStore":"android-keystore"}"#
        );
        let ios = mobile_capabilities_for_os("ios");
        assert_eq!(
            serde_json::to_string(&ios).unwrap(),
            r#"{"host":"mobile","nativeWindows":false,"multiGateway":true,"shortcuts":false,"tray":false,"nativeFilePicker":true,"shareSheet":true,"push":false,"backgroundStreams":false,"secureStore":"keychain"}"#
        );
        let current = mobile_capabilities();
        assert_eq!(current.host, Host::Mobile);
    }

    #[test]
    fn secure_store_follows_desktop_os() {
        let cases = [
            ("macos", SecureStore::Keychain),
            ("windows", SecureStore::CredentialManager),
            ("linux", SecureStore::SecretService),
            ("freebsd", SecureStore::SecretService),
        ];
        for (os, expected) in cases {
            assert_eq!(secure_store_for_os(os), expected, "{os}");
        }
    }

    #[test]
    fn secure_store_names_match_contract() {
        let cases = [
            (SecureStore::Keychain, "keychain"),
            (SecureStore::CredentialManager, "credential-manager"),
            (SecureStore::SecretService, "secret-service"),
            (SecureStore::AndroidKeystore, "android-keystore"),
        ];
        for (store, expected) in cases {
            assert_eq!(
                serde_json::to_string(&store).unwrap(),
                format!("\"{expected}\"")
            );
        }
    }
}
