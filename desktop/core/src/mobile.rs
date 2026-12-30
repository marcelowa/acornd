//! Saved gateways for the mobile webview bootstrap (ADR 0043, ADR 0048). The webview loads one
//! gateway-served frontend at a time, so only origins and names are stored: no token, cookie or
//! Rust gateway client lives here.

use std::fs;
use std::path::{Path, PathBuf};

use reqwest::Url;
use serde::{Deserialize, Serialize};

/// File name inside the app config folder.
pub const MOBILE_GATEWAY_FILE: &str = "mobile-gateway.json";

/// One saved gateway. An empty name means the view shows the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileGateway {
    pub origin: String,
    #[serde(default)]
    pub name: String,
}

/// The saved gateways and the origin the app opens on a cold start.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct MobileGatewayList {
    pub gateways: Vec<MobileGateway>,
    pub active: Option<String>,
}

impl MobileGatewayList {
    /// The active gateway's saved name, empty when it has none.
    pub fn active_name(&self) -> &str {
        self.gateways
            .iter()
            .find(|gateway| Some(&gateway.origin) == self.active.as_ref())
            .map_or("", |gateway| gateway.name.as_str())
    }
}

/// The file as any build wrote it: before the list it held one `origin`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredFile {
    #[serde(default)]
    origin: Option<String>,
    #[serde(default)]
    gateways: Vec<MobileGateway>,
    #[serde(default)]
    active: Option<String>,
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

/// The saved mobile gateways in the app config folder.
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

    /// Read the saved list. A missing file is an empty list (first run); a corrupt file is a loud
    /// error so the setup page can say so instead of silently forgetting every gateway.
    pub fn load(&self) -> Result<MobileGatewayList, String> {
        let cannot_read = |error: String| format!("cannot read {}: {error}", self.path.display());
        let text = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(MobileGatewayList::default());
            }
            Err(error) => return Err(cannot_read(error.to_string())),
        };
        let stored: StoredFile =
            serde_json::from_str(&text).map_err(|error| cannot_read(error.to_string()))?;
        let (mut gateways, active) = match stored.origin {
            Some(origin) => (
                vec![MobileGateway {
                    origin: origin.clone(),
                    name: String::new(),
                }],
                Some(origin),
            ),
            None => (stored.gateways, stored.active),
        };
        for gateway in &mut gateways {
            gateway.origin = normalize_gateway_origin(&gateway.origin).map_err(cannot_read)?;
        }
        let active = active
            .map(|origin| normalize_gateway_origin(&origin))
            .transpose()
            .map_err(cannot_read)?;
        Ok(MobileGatewayList { gateways, active })
    }

    /// Save a gateway and make it the active one, returning the origin to navigate to. An empty
    /// name keeps the saved name, so opening a gateway again does not erase it.
    pub fn open(&self, address: &str, name: &str) -> Result<String, String> {
        let origin = normalize_gateway_origin(address)?;
        // An unreadable file has already been reported on the setup page. Connecting from there
        // must replace it, or the app could never be set up again.
        let mut list = self.load().unwrap_or_default();
        let name = name.trim();
        match list
            .gateways
            .iter_mut()
            .find(|gateway| gateway.origin == origin)
        {
            Some(saved) if !name.is_empty() => saved.name = name.to_string(),
            Some(_) => {}
            None => list.gateways.push(MobileGateway {
                origin: origin.clone(),
                name: name.to_string(),
            }),
        }
        list.active = Some(origin.clone());
        self.write(&list)?;
        Ok(origin)
    }

    /// Change a saved gateway's address or name. The active mark follows a changed address.
    pub fn update(
        &self,
        address: &str,
        next: &str,
        name: &str,
    ) -> Result<MobileGatewayList, String> {
        let origin = normalize_gateway_origin(address)?;
        let next = normalize_gateway_origin(next)?;
        let mut list = self.load()?;
        if next != origin && list.gateways.iter().any(|gateway| gateway.origin == next) {
            return Err("That address is already saved".to_string());
        }
        let saved = list
            .gateways
            .iter_mut()
            .find(|gateway| gateway.origin == origin)
            .ok_or_else(|| "That gateway is not saved".to_string())?;
        saved.origin = next.clone();
        saved.name = name.trim().to_string();
        if list.active.as_ref() == Some(&origin) {
            list.active = Some(next);
        }
        self.write(&list)?;
        Ok(list)
    }

    /// Forget a gateway. Forgetting the active one makes the first one left active, so a cold
    /// start still opens something.
    pub fn forget(&self, address: &str) -> Result<MobileGatewayList, String> {
        let origin = normalize_gateway_origin(address)?;
        let mut list = self.load()?;
        list.gateways.retain(|gateway| gateway.origin != origin);
        if list.active.as_ref() == Some(&origin) {
            list.active = list.gateways.first().map(|gateway| gateway.origin.clone());
        }
        self.write(&list)?;
        Ok(list)
    }

    fn write(&self, list: &MobileGatewayList) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
        }
        let body = serde_json::to_string_pretty(list)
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
        Ok(())
    }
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

        fn store(&self) -> MobileGatewayStore {
            MobileGatewayStore::new(self.0.join(MOBILE_GATEWAY_FILE))
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const HOME: &str = "https://home.example.ts.net";
    const LAB: &str = "https://lab.example.ts.net:8443";

    fn saved(origin: &str, name: &str) -> MobileGateway {
        MobileGateway {
            origin: origin.to_string(),
            name: name.to_string(),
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
    fn opening_a_second_gateway_keeps_the_first() {
        let dir = TempDir::new();
        let store = dir.store();
        assert_eq!(store.load().unwrap(), MobileGatewayList::default());

        assert_eq!(store.open(&format!("{HOME}/"), "").unwrap(), HOME);
        store.open(LAB, " lab ").unwrap();
        let list = store.load().unwrap();
        assert_eq!(list.gateways, [saved(HOME, ""), saved(LAB, "lab")]);
        assert_eq!(list.active.as_deref(), Some(LAB));
        assert_eq!(list.active_name(), "lab");

        // Opening a saved gateway again moves the active mark and keeps its name.
        store.open(HOME, "").unwrap();
        store.open(LAB, "").unwrap();
        store.open(HOME, "home").unwrap();
        let list = store.load().unwrap();
        assert_eq!(list.gateways, [saved(HOME, "home"), saved(LAB, "lab")]);
        assert_eq!(list.active.as_deref(), Some(HOME));
    }

    #[test]
    fn the_single_gateway_file_reads_as_a_list_of_one() {
        let dir = TempDir::new();
        let store = dir.store();
        fs::write(store.path(), format!("{{\n  \"origin\": \"{HOME}\"\n}}")).unwrap();

        let list = store.load().unwrap();
        assert_eq!(list.gateways, [saved(HOME, "")]);
        assert_eq!(list.active.as_deref(), Some(HOME));
        assert_eq!(list.active_name(), "");

        store.open(LAB, "").unwrap();
        assert_eq!(
            store.load().unwrap().gateways,
            [saved(HOME, ""), saved(LAB, "")]
        );
    }

    #[test]
    fn update_moves_the_active_mark_with_the_address() {
        let dir = TempDir::new();
        let store = dir.store();
        store.open(LAB, "lab").unwrap();
        store.open(HOME, "").unwrap();

        // A rename leaves the address and the active mark alone.
        let list = store.update(LAB, LAB, " Home lab ").unwrap();
        assert_eq!(list.gateways, [saved(LAB, "Home lab"), saved(HOME, "")]);
        assert_eq!(list.active.as_deref(), Some(HOME));

        let moved = "https://moved.example.ts.net";
        let list = store.update(HOME, moved, "").unwrap();
        assert_eq!(list.gateways, [saved(LAB, "Home lab"), saved(moved, "")]);
        assert_eq!(list.active.as_deref(), Some(moved));
        assert_eq!(store.load().unwrap(), list);
    }

    #[test]
    fn update_refuses_a_taken_or_unknown_address() {
        let dir = TempDir::new();
        let store = dir.store();
        store.open(LAB, "lab").unwrap();
        store.open(HOME, "").unwrap();
        let before = store.load().unwrap();

        assert_eq!(
            store.update(HOME, LAB, "").unwrap_err(),
            "That address is already saved"
        );
        assert_eq!(
            store
                .update("https://other.example.ts.net", HOME, "")
                .unwrap_err(),
            "That address is already saved"
        );
        assert_eq!(
            store
                .update(
                    "https://other.example.ts.net",
                    "https://new.example.ts.net",
                    ""
                )
                .unwrap_err(),
            "That gateway is not saved"
        );
        assert_eq!(store.load().unwrap(), before);
    }

    #[test]
    fn forgetting_the_active_gateway_makes_another_active() {
        let dir = TempDir::new();
        let store = dir.store();
        store.open(HOME, "").unwrap();
        store.open(LAB, "lab").unwrap();

        let list = store.forget(LAB).unwrap();
        assert_eq!(list.gateways, [saved(HOME, "")]);
        assert_eq!(list.active.as_deref(), Some(HOME));

        let list = store.forget(HOME).unwrap();
        assert_eq!(list, MobileGatewayList::default());
        assert_eq!(store.load().unwrap(), list);
    }

    #[test]
    fn forgetting_another_gateway_keeps_the_active_one() {
        let dir = TempDir::new();
        let store = dir.store();
        store.open(HOME, "").unwrap();
        store.open(LAB, "lab").unwrap();

        let list = store.forget(HOME).unwrap();
        assert_eq!(list.gateways, [saved(LAB, "lab")]);
        assert_eq!(list.active.as_deref(), Some(LAB));
    }

    #[test]
    fn a_corrupt_file_is_loud_and_connecting_replaces_it() {
        let dir = TempDir::new();
        let store = dir.store();
        for body in [
            "{not json",
            "{\"surprise\": 1}",
            "{\"origin\": \"http://x\"}",
        ] {
            fs::write(store.path(), body).unwrap();
            let error = store.load().unwrap_err();
            assert!(error.contains("cannot read"), "{body}: {error}");
        }

        store.open(HOME, "").unwrap();
        assert_eq!(store.load().unwrap().gateways, [saved(HOME, "")]);
    }

    #[test]
    fn an_invalid_address_writes_nothing() {
        let dir = TempDir::new();
        let store = dir.store();
        assert_eq!(
            store.open("http://home.example.ts.net", "").unwrap_err(),
            "Gateway address must use https://"
        );
        assert!(!store.path().exists());
    }
}
