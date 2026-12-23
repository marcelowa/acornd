//! Saved gateway origin for the mobile webview bootstrap (ADR 0043). The mobile shell loads the
//! gateway-served frontend from this https origin, so only the origin is stored: no token, cookie
//! or Rust gateway client lives here.

use std::fs;
use std::path::{Path, PathBuf};

use reqwest::Url;
use serde::{Deserialize, Serialize};

/// File name inside the app config folder.
pub const MOBILE_GATEWAY_FILE: &str = "mobile-gateway.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredMobileGateway {
    origin: String,
}

/// Validate a gateway address and return its https origin with no trailing slash.
pub fn normalize_gateway_origin(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Gateway address is required".to_string());
    }
    let url =
        Url::parse(trimmed).map_err(|_| "Gateway address must start with https://".to_string())?;
    if url.scheme() != "https" {
        return Err("Gateway address must use https://".to_string());
    }
    if url.host_str().unwrap_or("").is_empty() {
        return Err("Gateway address needs a host".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Gateway address must not include a username or password".to_string());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("Gateway address must not include a query or fragment".to_string());
    }
    if url.path() != "/" && !url.path().is_empty() {
        return Err("Gateway address must not include a path".to_string());
    }
    Ok(url.origin().ascii_serialization())
}

/// The saved mobile gateway origin in the app config folder.
#[derive(Debug, Clone)]
pub struct MobileGatewayStore {
    path: PathBuf,
}

impl MobileGatewayStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Read the saved origin. A missing file means first run; a corrupt file is a loud error so
    /// the setup page can ask again instead of silently keeping a broken address.
    pub fn load(&self) -> Result<Option<String>, String> {
        match fs::read_to_string(&self.path) {
            Ok(text) => {
                let stored: StoredMobileGateway = serde_json::from_str(&text)
                    .map_err(|error| format!("cannot read {}: {error}", self.path.display()))?;
                normalize_gateway_origin(&stored.origin)
                    .map(Some)
                    .map_err(|error| format!("cannot read {}: {error}", self.path.display()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("cannot read {}: {error}", self.path.display())),
        }
    }

    /// Validate and save the origin, returning the normalized origin used for navigation.
    pub fn save(&self, address: &str) -> Result<String, String> {
        let origin = normalize_gateway_origin(address)?;
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
        }
        let body = serde_json::to_string_pretty(&StoredMobileGateway {
            origin: origin.clone(),
        })
        .map_err(|error| format!("cannot write {}: {error}", self.path.display()))?;
        let mut temporary = self.path.clone().into_os_string();
        temporary.push(".tmp");
        let temporary = PathBuf::from(temporary);
        fs::write(&temporary, body.as_bytes())
            .map_err(|error| format!("cannot write {}: {error}", temporary.display()))?;
        if let Err(error) = fs::rename(&temporary, &self.path) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("cannot write {}: {error}", self.path.display()));
        }
        Ok(origin)
    }

    /// Remove the saved origin only on an explicit forget/change-gateway action. Sign-out and
    /// session expiry touch the browser cookie, never this file.
    pub fn clear(&self) -> Result<(), String> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("cannot remove {}: {error}", self.path.display())),
        }
    }
}

/// True when a URL is one of the app's bundled asset documents rather than a gateway origin.
/// Mobile cold start loads the bundle first, so only that document may be redirected to the
/// saved gateway once its load has finished; a later Back from the gateway must stay there.
pub fn is_bundled_asset_url(input: &str) -> bool {
    let Ok(url) = Url::parse(input) else {
        return false;
    };
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

/// The URL a finished asset page should open on cold start when a gateway origin is saved.
/// Returns None on first run, for a corrupt saved origin, or for any page already off the bundle.
pub fn cold_start_navigation(current_url: &str, saved_origin: Option<&str>) -> Option<String> {
    if !is_bundled_asset_url(current_url) {
        return None;
    }
    let origin = normalize_gateway_origin(saved_origin?).ok()?;
    Some(format!("{origin}/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0);
            let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir()
                .join(format!("acornd-mobile-{}-{nanos}-{id}", std::process::id()));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn normalizes_only_plain_https_origins() {
        let cases = [
            (
                "https://coding.example.ts.net",
                "https://coding.example.ts.net",
            ),
            (
                "  https://coding.example.ts.net/  ",
                "https://coding.example.ts.net",
            ),
            (
                "https://coding.example.ts.net:8443",
                "https://coding.example.ts.net:8443",
            ),
            (
                "https://coding.example.ts.net:443/",
                "https://coding.example.ts.net",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(
                normalize_gateway_origin(input).unwrap(),
                expected,
                "{input}"
            );
        }
    }

    #[test]
    fn refuses_non_https_paths_queries_and_credentials() {
        let cases = [
            ("", "Gateway address is required"),
            (
                "coding.example.ts.net",
                "Gateway address must start with https://",
            ),
            (
                "http://coding.example.ts.net",
                "Gateway address must use https://",
            ),
            (
                "https://coding.example.ts.net/api",
                "Gateway address must not include a path",
            ),
            (
                "https://coding.example.ts.net/?x=1",
                "Gateway address must not include a query or fragment",
            ),
            (
                "https://coding.example.ts.net/#x",
                "Gateway address must not include a query or fragment",
            ),
            (
                "https://user:pass@coding.example.ts.net",
                "Gateway address must not include a username or password",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(
                normalize_gateway_origin(input).unwrap_err(),
                expected,
                "{input}"
            );
        }
    }

    #[test]
    fn store_round_trips_and_reports_missing_or_corrupt_files() {
        let dir = TempDir::new();
        let store = MobileGatewayStore::new(dir.0.join(MOBILE_GATEWAY_FILE));
        assert_eq!(store.load().unwrap(), None);

        let origin = store.save("https://home.example.ts.net/").unwrap();
        assert_eq!(origin, "https://home.example.ts.net");
        assert_eq!(store.load().unwrap(), Some(origin));

        let replaced = store.save("https://lab.example.ts.net:8443").unwrap();
        assert_eq!(replaced, "https://lab.example.ts.net:8443");
        assert_eq!(store.load().unwrap(), Some(replaced));

        fs::write(store.path(), "{not json").unwrap();
        let error = store.load().unwrap_err();
        assert!(error.contains("cannot read"), "{error}");
    }

    #[test]
    fn store_refuses_invalid_address_without_writing() {
        let dir = TempDir::new();
        let store = MobileGatewayStore::new(dir.0.join(MOBILE_GATEWAY_FILE));
        assert_eq!(
            store.save("http://home.example.ts.net").unwrap_err(),
            "Gateway address must use https://"
        );
        assert!(!store.path().exists());
    }

    #[test]
    fn cold_start_navigates_only_the_bundled_asset_to_a_saved_origin() {
        let cases = [
            (
                "tauri://localhost/index.html",
                Some("https://home.example.ts.net"),
                Some("https://home.example.ts.net/"),
            ),
            (
                "http://tauri.localhost/index.html",
                Some("https://home.example.ts.net/"),
                Some("https://home.example.ts.net/"),
            ),
            (
                "https://home.example.ts.net/",
                Some("https://home.example.ts.net"),
                None,
            ),
            ("tauri://localhost/index.html", None, None),
            (
                "tauri://localhost/index.html",
                Some("http://home.example.ts.net"),
                None,
            ),
            (
                "https://home.example.ts.net/",
                Some("https://other.example.ts.net"),
                None,
            ),
        ];
        for (current, saved, expected) in cases {
            assert_eq!(
                cold_start_navigation(current, saved),
                expected.map(str::to_string),
                "current={current}, saved={saved:?}"
            );
        }
    }

    #[test]
    fn bundled_asset_detection_does_not_treat_gateway_origins_as_the_bundle() {
        let cases = [
            ("tauri://localhost/index.html", true),
            ("http://tauri.localhost/index.html", true),
            ("https://tauri.localhost/index.html", true),
            ("https://home.example.ts.net/", false),
            ("http://127.0.0.1:7777/", false),
            ("not a url", false),
        ];
        for (input, expected) in cases {
            assert_eq!(is_bundled_asset_url(input), expected, "{input}");
        }
    }

    #[test]
    fn saved_origin_survives_session_loss_and_clears_only_explicitly() {
        let dir = TempDir::new();
        let store = MobileGatewayStore::new(dir.0.join(MOBILE_GATEWAY_FILE));
        let origin = store.save("https://home.example.ts.net").unwrap();

        // Sign-out and 401 responses clear the browser session cookie; the saved origin stays
        // readable, so each cold start still replaces the bundled page with the same gateway.
        assert_eq!(store.load().unwrap(), Some(origin.clone()));
        assert_eq!(
            cold_start_navigation(
                "http://tauri.localhost/index.html",
                store.load().unwrap().as_deref()
            ),
            Some("https://home.example.ts.net/".to_string())
        );
        assert_eq!(
            cold_start_navigation(
                "https://home.example.ts.net/",
                store.load().unwrap().as_deref()
            ),
            None
        );

        // Explicit forget is the only operation that removes the saved address.
        store.clear().unwrap();
        assert_eq!(store.load().unwrap(), None);
        assert_eq!(
            cold_start_navigation(
                "http://tauri.localhost/index.html",
                store.load().unwrap().as_deref()
            ),
            None
        );
        store.clear().unwrap();
    }
}
