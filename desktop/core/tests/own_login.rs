mod support;

use std::sync::{Arc, Mutex};

use acornd_core::config::{
    ConfigStore, CredentialKind, GatewayConfig, MemoryConfigStore, SavedGateway,
};
use acornd_core::credentials::{
    CredentialStore, MemoryCredentialStore, SecretCredentialStore, SecretStore,
};
use acornd_core::gateway::{self, Client, GatewayError, SessionInfo};
use acornd_core::shell::{GatewayService, GatewayState};
use serde_json::{json, Value};
use support::{FakeGateway, Reply};

#[derive(Clone)]
struct SpySecretStore {
    inner: acornd_core::credentials::MemorySecretStore,
    gets: Arc<Mutex<Vec<String>>>,
    sets: Arc<Mutex<Vec<String>>>,
    deletes: Arc<Mutex<Vec<String>>>,
}

impl SpySecretStore {
    fn new() -> Self {
        Self {
            inner: acornd_core::credentials::MemorySecretStore::new(),
            gets: Arc::new(Mutex::new(Vec::new())),
            sets: Arc::new(Mutex::new(Vec::new())),
            deletes: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn gets(&self) -> Vec<String> {
        self.gets.lock().expect("gets lock").clone()
    }

    fn sets(&self) -> Vec<String> {
        self.sets.lock().expect("sets lock").clone()
    }

    fn deletes(&self) -> Vec<String> {
        self.deletes.lock().expect("deletes lock").clone()
    }
}

impl SecretStore for SpySecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        self.gets.lock().expect("gets lock").push(key.to_string());
        self.inner.get(key)
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.sets.lock().expect("sets lock").push(key.to_string());
        self.inner.set(key, value)
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        self.deletes
            .lock()
            .expect("deletes lock")
            .push(key.to_string());
        self.inner.delete(key)
    }
}

fn login_reply(cookie: &str, email: &str) -> Reply {
    Reply::json(
        "200 OK",
        &format!(
            r#"{{"setup":false,"owner":"{email}","email":"{email}","signedIn":true,"verified":true}}"#
        ),
    )
    .with_header(
        "Set-Cookie",
        &format!("acornd_session={cookie}; Path=/; Max-Age=15552000; HttpOnly; SameSite=Lax"),
    )
}

fn request_json(request: &support::Request) -> Value {
    serde_json::from_str(request.body()).expect("json request body")
}

#[test]
fn desktop_login_helpers_send_desktop_metadata_and_capture_cookie() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/session") => login_reply("password-cookie", "ada@example.com"),
        ("POST", "/api/session/token") => login_reply("token-cookie", "owner@example.com"),
        ("POST", "/api/links/redeem") => login_reply("link-cookie", "ana@example.com"),
        _ => Reply::text("404 Not Found", "no route"),
    });

    let password = gateway::login_password(
        &gateway.address,
        "ada@example.com",
        "a long enough password",
        "Studio",
    )
    .expect("password login");
    assert_eq!(password.cookie, "password-cookie");
    assert_eq!(password.session.email, "ada@example.com");
    assert!(password.session.signed_in && password.session.verified);

    let token =
        gateway::login_token(&gateway.address, "  install-token  ", "Home").expect("token login");
    assert_eq!(token.cookie, "token-cookie");
    assert_eq!(token.session.email, "owner@example.com");

    let link = gateway::redeem_link(
        &gateway.address,
        "ABCD-EFGH-2345-6789",
        "a fresh long password",
        "Laptop",
    )
    .expect("link redeem");
    assert_eq!(link.cookie, "link-cookie");
    assert_eq!(link.session.email, "ana@example.com");

    let requests = gateway.requests();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        request_json(&requests[0]),
        json!({
            "email": "ada@example.com",
            "password": "a long enough password",
            "client": "desktop",
            "label": "Studio"
        })
    );
    assert_eq!(
        request_json(&requests[1]),
        json!({
            "secret": "install-token",
            "client": "desktop",
            "label": "Home"
        })
    );
    assert_eq!(
        request_json(&requests[2]),
        json!({
            "token": "ABCD-EFGH-2345-6789",
            "password": "a fresh long password",
            "client": "desktop",
            "label": "Laptop"
        })
    );
    for request in &requests {
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("cookie"), None);
        assert!(request
            .header("content-type")
            .is_some_and(|value| value.starts_with("application/json")));
    }
    assert!(matches!(
        gateway::login_token(&gateway.address, "   ", "Home"),
        Err(GatewayError::NoToken)
    ));
}

#[test]
fn session_client_uses_cookie_and_exposes_step_up_code() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/session/verify") => Reply::json(
            "200 OK",
            r#"{"setup":false,"email":"ada@example.com","signedIn":true,"verified":true}"#,
        ),
        ("GET", "/api/session/devices") => Reply::json(
            "200 OK",
            r#"{"devices":[{"id":"dev-1","client":"desktop","label":"Studio","created":"2026-12-01T10:00:00Z","last_seen":"2026-12-23T12:00:00Z","expires_at":"2027-06-21T12:00:00Z","current":true}]}"#,
        ),
        ("DELETE", "/api/session/devices/dev-2") => Reply::json(
            "200 OK",
            r#"{"devices":[{"id":"dev-1","client":"desktop","label":"Studio","created":"2026-12-01T10:00:00Z","last_seen":"2026-12-23T12:00:00Z","expires_at":"2027-06-21T12:00:00Z","current":true}]}"#,
        ),
        ("POST", "/api/session/sign-out-all") => Reply::json(
            "200 OK",
            r#"{"setup":false,"email":"","signedIn":false,"verified":false}"#,
        ),
        ("POST", "/api/account/password") => {
            let body = request_json(request);
            if body["password"] == "a new long password" {
                Reply::json(
                    "200 OK",
                    r#"{"setup":false,"email":"ada@example.com","signedIn":true,"verified":true}"#,
                )
            } else {
                Reply::json(
                    "403 Forbidden",
                    r#"{"error":"step_up_required","message":"confirm your password to continue"}"#,
                )
            }
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");

    let verified = client
        .verify_session("a long enough password")
        .expect("verify");
    assert!(verified.verified && verified.signed_in);
    let devices = client.session_devices().expect("devices");
    assert_eq!(devices["devices"][0]["id"], "dev-1");
    assert_eq!(devices["devices"][0]["client"], "desktop");
    assert_eq!(devices["devices"][0]["label"], "Studio");
    assert_eq!(devices["devices"][0]["current"], true);
    let revoked = client.revoke_session("dev-2").expect("revoke");
    assert_eq!(revoked["devices"][0]["id"], "dev-1");
    let changed = client
        .change_password("a new long password")
        .expect("change password");
    assert_eq!(changed.email, "ada@example.com");

    match client.change_password("blocked password") {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 403);
            assert_eq!(error.code(), Some("step_up_required"));
            assert_eq!(error.message, "confirm your password to continue");
            let encoded: Value = serde_json::from_str(&error.to_string()).expect("encoded error");
            assert_eq!(
                encoded,
                json!({
                    "error": "step_up_required",
                    "status": 403,
                    "message": "confirm your password to continue"
                })
            );
        }
        other => panic!("expected step-up refusal, got {other:?}"),
    }
    let signed_out = client.sign_out_all().expect("sign out all");
    assert!(!signed_out.signed_in);

    let requests = gateway.requests();
    assert_eq!(requests.len(), 6);
    assert_eq!(
        request_json(&requests[0]),
        json!({"password": "a long enough password"})
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn legacy_gateway_keychain_items_are_never_read_or_deleted() {
    let secrets = SpySecretStore::new();
    secrets
        .inner
        .set("gateway:owner", "old-install-token")
        .expect("seed old slot");
    let credentials = SecretCredentialStore::with_secrets(secrets.clone());
    let config = MemoryConfigStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "owner".to_string(),
                label: Some("Owner".to_string()),
                address: "http://127.0.0.1:1".to_string(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("owner".to_string()),
        })
        .expect("save legacy config");
    let service = GatewayService::new(config, credentials.clone());

    let error = service.restore().expect_err("missing new-slot token");
    assert!(error.contains("no saved session"), "error: {error}");
    assert_eq!(secrets.gets(), vec!["session:owner".to_string()]);
    assert!(secrets.deletes().is_empty());
    assert_eq!(
        secrets.inner.get("gateway:owner").expect("old slot"),
        Some("old-install-token".to_string())
    );
    assert_eq!(
        service.gateways_state().expect("store").gateways[0].state,
        GatewayState::Unauthorized
    );

    service.forget_gateway("owner").expect("forget legacy");
    assert_eq!(secrets.deletes(), vec!["session:owner".to_string()]);
    assert_eq!(
        secrets.inner.get("gateway:owner").expect("old slot"),
        Some("old-install-token".to_string())
    );
    assert!(secrets.sets().iter().all(|key| key.starts_with("session:")));
    assert!(secrets.gets().iter().all(|key| key.starts_with("session:")));
    assert!(secrets
        .deletes()
        .iter()
        .all(|key| key.starts_with("session:")));
    assert_eq!(credentials.get_token("owner").expect("new slot"), None);
}

#[test]
fn shell_password_token_and_link_login_store_the_returned_cookie_in_the_new_slot() {
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        match (request.method(), request.target()) {
            ("POST", "/api/session") => {
                let body = request_json(request);
                assert_eq!(body["client"], "desktop");
                assert_eq!(body["label"], "Studio");
                login_reply("password-session", "ada@example.com")
            }
            ("POST", "/api/session/token") => {
                let body = request_json(request);
                assert_eq!(
                    body,
                    json!({"secret": "install-token", "client": "desktop", "label": "Studio"})
                );
                login_reply("token-session", "owner@example.com")
            }
            ("POST", "/api/links/redeem") => {
                let body = request_json(request);
                assert_eq!(body["client"], "desktop");
                assert_eq!(body["label"], "Studio");
                login_reply("link-session", "ana@example.com")
            }
            ("GET", "/api/session")
                if matches!(
                    cookie.as_deref(),
                    Some(
                        "acornd_session=password-session"
                            | "acornd_session=token-session"
                            | "acornd_session=link-session"
                    )
                ) =>
            {
                let email = match cookie.as_deref() {
                    Some("acornd_session=password-session") => "ada@example.com",
                    Some("acornd_session=token-session") => "owner@example.com",
                    _ => "ana@example.com",
                };
                Reply::json(
                    "200 OK",
                    &format!(
                        r#"{{"setup":false,"owner":"{email}","email":"{email}","signedIn":true}}"#
                    ),
                )
            }
            ("GET", "/api/workspaces")
                if matches!(
                    cookie.as_deref(),
                    Some(
                        "acornd_session=password-session"
                            | "acornd_session=token-session"
                            | "acornd_session=link-session"
                    )
                ) =>
            {
                Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
            }
            ("GET", "/api/workspaces/personal/state")
                if matches!(
                    cookie.as_deref(),
                    Some(
                        "acornd_session=password-session"
                            | "acornd_session=token-session"
                            | "acornd_session=link-session"
                    )
                ) =>
            {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            ("DELETE", "/api/session") => Reply::json(
                "200 OK",
                r#"{"setup":false,"email":"","signedIn":false,"verified":false}"#,
            ),
            _ => Reply::text("401 Unauthorized", "bad session cookie"),
        }
    });
    let config = MemoryConfigStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "studio".to_string(),
                label: Some("Studio".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("studio".to_string()),
        })
        .expect("save config");
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let session = service
        .sign_in_with_password("ada@example.com", "a long enough password")
        .expect("password sign in");
    assert_eq!(
        session,
        SessionInfo {
            setup: false,
            owner: "ada@example.com".to_string(),
            email: "ada@example.com".to_string(),
            signed_in: true,
            verified: false,
        }
    );
    assert_eq!(
        credentials.get_token("studio").expect("stored cookie"),
        Some("password-session".to_string())
    );
    assert_eq!(
        config.load().expect("config").gateways[0].credential,
        CredentialKind::Cookie
    );
    assert!(service.load_workspace("personal").is_ok());

    service.sign_out().expect("sign out");
    assert_eq!(credentials.get_token("studio").expect("cleared"), None);
    assert_eq!(
        service.gateways_state().expect("store").gateways[0].state,
        GatewayState::Unauthorized
    );

    let token_session = service
        .sign_in_with_token("install-token")
        .expect("token sign in");
    assert_eq!(token_session.email, "owner@example.com");
    assert_eq!(
        credentials.get_token("studio").expect("stored session"),
        Some("token-session".to_string())
    );
    assert!(service.load_workspace("personal").is_ok());

    let link_session = service
        .redeem_link("ABCD-EFGH-2345-6789", "a fresh long password")
        .expect("link redeem");
    assert_eq!(link_session.email, "ana@example.com");
    assert_eq!(
        credentials
            .get_token("studio")
            .expect("stored link session"),
        Some("link-session".to_string())
    );

    let requests = gateway.requests();
    for request in &requests {
        assert_eq!(request.header("authorization"), None);
    }
    let authenticated: Vec<String> = requests
        .iter()
        .filter_map(|request| request.header("cookie"))
        .collect();
    assert!(authenticated.contains(&"acornd_session=password-session".to_string()));
    assert!(authenticated.contains(&"acornd_session=token-session".to_string()));
    assert!(authenticated.contains(&"acornd_session=link-session".to_string()));
}

#[test]
fn connect_stores_the_session_cookie_not_the_install_token() {
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        match (request.method(), request.target()) {
            ("POST", "/api/session/token") => {
                let body = request_json(request);
                assert_eq!(
                    body,
                    json!({"secret": "install-token", "client": "desktop", "label": "Lab"})
                );
                login_reply("fresh-session", "lab@example.com")
            }
            ("GET", "/api/session")
                if cookie.as_deref() == Some("acornd_session=fresh-session") =>
            {
                Reply::json(
                    "200 OK",
                    r#"{"setup":false,"owner":"lab@example.com","email":"lab@example.com","signedIn":true}"#,
                )
            }
            ("GET", "/api/workspaces")
                if cookie.as_deref() == Some("acornd_session=fresh-session") =>
            {
                Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
            }
            ("GET", "/api/workspaces/personal/state")
                if cookie.as_deref() == Some("acornd_session=fresh-session") =>
            {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            _ => Reply::text("401 Unauthorized", "no session"),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .connect(&gateway.address, "install-token", Some("Lab"))
        .expect("connect");
    assert_eq!(info.id, "lab");
    assert_eq!(info.email, "lab@example.com");
    assert_eq!(
        credentials.get_token("lab").expect("stored cookie"),
        Some("fresh-session".to_string())
    );
    assert_ne!(
        credentials.get_token("lab").expect("stored cookie"),
        Some("install-token".to_string())
    );
    assert_eq!(
        config.load().expect("config").gateways[0].credential,
        CredentialKind::Cookie
    );
    assert!(service.load_workspace("personal").is_ok());
    for request in gateway.requests() {
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn shell_account_device_and_people_methods_send_cookie_and_preserve_step_up_shape() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"ada@example.com","email":"ada@example.com","signedIn":true}"#,
        ),
        ("GET", "/api/workspaces") => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        ("POST", "/api/session/verify") => Reply::json(
            "200 OK",
            r#"{"setup":false,"email":"ada@example.com","signedIn":true,"verified":true}"#,
        ),
        ("GET", "/api/session/devices") => Reply::json(
            "200 OK",
            r#"{"devices":[{"id":"dev-1","client":"desktop","label":"Studio","created":"2026-12-01T10:00:00Z","last_seen":"2026-12-23T12:00:00Z","expires_at":"2027-06-21T12:00:00Z","current":true}]}"#,
        ),
        ("DELETE", "/api/session/devices/dev-current") => {
            Reply::json("200 OK", r#"{"devices":[]}"#)
        }
        ("POST", "/api/account/password") => {
            let body = request_json(request);
            if body["password"] == "a new long password" {
                Reply::json(
                    "200 OK",
                    r#"{"setup":false,"email":"ada@example.com","signedIn":true,"verified":true}"#,
                )
            } else {
                Reply::json(
                    "403 Forbidden",
                    r#"{"error":"step_up_required","message":"confirm your password to continue"}"#,
                )
            }
        }
        ("POST", "/api/session/sign-out-all") => Reply::json(
            "200 OK",
            r#"{"setup":false,"email":"","signedIn":false,"verified":false}"#,
        ),
        ("POST", "/api/people/ana%40example.com/invite") => Reply::json(
            "200 OK",
            r#"{"people":[],"url":"/invite#A","code":"A","expires":"2026-12-24T12:00:00Z"}"#,
        ),
        ("POST", "/api/people/ana%40example.com/reset") => Reply::json(
            "200 OK",
            r#"{"people":[],"url":"/reset#B","code":"B","expires":"2026-12-24T12:00:00Z"}"#,
        ),
        ("POST", "/api/people/ana%40example.com/sessions/revoke") => {
            Reply::json("200 OK", r#"{"people":[]}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "alpha".to_string(),
                label: Some("Alpha".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("alpha".to_string()),
        })
        .expect("save config");
    let credentials = MemoryCredentialStore::new();
    credentials
        .set_token("alpha", "cookie-a")
        .expect("seed cookie");
    let service = GatewayService::new(config, credentials.clone());
    service.restore().expect("restore").expect("gateway");

    assert!(
        service
            .verify_session("a long enough password")
            .expect("verify")
            .verified
    );
    let error = service
        .change_password("blocked password")
        .expect_err("step-up refusal");
    let encoded: Value = serde_json::from_str(&error).expect("encoded step-up error");
    assert_eq!(encoded["error"], "step_up_required");
    assert_eq!(encoded["status"], 403);
    assert_eq!(encoded["message"], "confirm your password to continue");
    assert_eq!(
        service
            .change_password("a new long password")
            .expect("change")
            .email,
        "ada@example.com"
    );
    assert_eq!(
        service.session_devices().expect("devices")["devices"][0]["id"],
        "dev-1"
    );
    assert_eq!(
        service
            .create_invite_link("ana@example.com")
            .expect("invite")["code"],
        "A"
    );
    assert_eq!(
        service.create_reset_link("ana@example.com").expect("reset")["code"],
        "B"
    );
    assert_eq!(
        service
            .revoke_person_sessions("ana@example.com")
            .expect("revoke person sessions")["people"],
        json!([])
    );

    // Revoking the current desktop device clears the stored token, like sign out.
    service
        .revoke_session("dev-current")
        .expect("revoke current");
    assert_eq!(credentials.get_token("alpha").expect("cleared"), None);
    assert_eq!(
        service.gateways_state().expect("store").gateways[0].state,
        GatewayState::Unauthorized
    );
}

#[test]
fn shell_sign_out_all_and_revoke_other_session_keep_current_device_until_it_is_revoked() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"ada@example.com","email":"ada@example.com","signedIn":true}"#,
        ),
        ("GET", "/api/workspaces") => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        ("DELETE", "/api/session/devices/dev-2") => Reply::json(
            "200 OK",
            r#"{"devices":[{"id":"dev-1","client":"desktop","label":"Studio","created":"2026-12-01T10:00:00Z","last_seen":"2026-12-23T12:00:00Z","expires_at":"2027-06-21T12:00:00Z","current":true}]}"#,
        ),
        ("POST", "/api/session/sign-out-all") => Reply::json(
            "200 OK",
            r#"{"setup":false,"email":"","signedIn":false,"verified":false}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "alpha".to_string(),
                label: Some("Alpha".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("alpha".to_string()),
        })
        .expect("save config");
    let credentials = MemoryCredentialStore::new();
    credentials.set_token("alpha", "cookie-a").expect("seed");
    let service = GatewayService::new(config, credentials.clone());
    service.restore().expect("restore").expect("gateway");

    let devices = service.revoke_session("dev-2").expect("revoke other");
    assert_eq!(devices["devices"][0]["current"], true);
    assert_eq!(
        credentials.get_token("alpha").expect("kept"),
        Some("cookie-a".to_string())
    );
    assert!(!gateway
        .requests()
        .iter()
        .any(|request| request.target() == "/api/session/sign-out-all"));

    let signed_out = service.sign_out_all().expect("sign out all");
    assert!(!signed_out.signed_in);
    assert_eq!(credentials.get_token("alpha").expect("cleared"), None);
    assert_eq!(
        service.gateways_state().expect("store").gateways[0].state,
        GatewayState::Unauthorized
    );
    let requests = gateway.requests();
    let last = requests.last().expect("sign out all request");
    assert_eq!(last.method(), "POST");
    assert_eq!(last.target(), "/api/session/sign-out-all");
    assert_eq!(
        last.header("cookie").as_deref(),
        Some("acornd_session=cookie-a")
    );
    for request in &requests {
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn connect_with_password_signs_in_stores_cookie_and_updates_the_same_address() {
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        match (request.method(), request.target()) {
            ("POST", "/api/session") => {
                let body = request_json(request);
                assert_eq!(body["email"], "ada@example.com");
                assert_eq!(body["client"], "desktop");
                assert_eq!(body["label"], "Lab");
                login_reply("password-session", "ada@example.com")
            }
            ("GET", "/api/session")
                if cookie.as_deref() == Some("acornd_session=password-session") =>
            {
                Reply::json(
                    "200 OK",
                    r#"{"setup":false,"owner":"ada@example.com","email":"ada@example.com","signedIn":true}"#,
                )
            }
            ("GET", "/api/workspaces")
                if cookie.as_deref() == Some("acornd_session=password-session") =>
            {
                Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
            }
            ("GET", "/api/workspaces/personal/state")
                if cookie.as_deref() == Some("acornd_session=password-session") =>
            {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            _ => Reply::text("401 Unauthorized", "no session"),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .connect_with_password(
            gateway.address_without_scheme(),
            "  ada@example.com  ",
            "a long enough password",
            Some("  Lab  "),
        )
        .expect("password connect");
    assert_eq!(info.id, "lab");
    assert_eq!(info.name, "Lab");
    assert_eq!(info.address, gateway.address);
    assert_eq!(info.email, "ada@example.com");
    assert_eq!(
        credentials.get_token("lab").expect("stored cookie"),
        Some("password-session".to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].id, "lab");
    assert_eq!(saved.gateways[0].credential, CredentialKind::Cookie);
    assert_eq!(saved.active_id.as_deref(), Some("lab"));
    assert!(service.load_workspace("personal").is_ok());

    let again = service
        .connect_with_password(
            &gateway.address,
            "ada@example.com",
            "another long password",
            None,
        )
        .expect("second password connect");
    assert_eq!(again.id, "lab");
    assert_eq!(again.name, "Lab");
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].label.as_deref(), Some("Lab"));

    let requests = gateway.requests();
    assert_eq!(requests.len(), 7);
    let login_requests: Vec<&support::Request> = requests
        .iter()
        .filter(|request| request.target() == "/api/session" && request.method() == "POST")
        .collect();
    assert_eq!(login_requests.len(), 2);
    for request in &login_requests {
        assert_eq!(request.header("cookie"), None);
        let body = request_json(request);
        assert_eq!(body["email"], "ada@example.com");
        assert_eq!(body["client"], "desktop");
        assert_eq!(body["label"], "Lab");
    }
    for request in &requests {
        assert_eq!(request.header("authorization"), None);
        if request.target() != "/api/session" || request.method() != "POST" {
            assert_eq!(
                request.header("cookie").as_deref(),
                Some("acornd_session=password-session")
            );
        }
    }
    let info_json = serde_json::to_string(&again).expect("info json");
    assert!(!info_json.contains("password"), "info leaked the password");
}

#[test]
fn connect_with_password_refusal_returns_the_gateway_sentence_and_saves_nothing() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/session") => Reply::text(
            "401 Unauthorized",
            "that email address and password do not match",
        ),
        _ => Reply::text("401 Unauthorized", "no session"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let error = service
        .connect_with_password(
            &gateway.address,
            "ada@example.com",
            "a wrong long password",
            Some("Lab"),
        )
        .expect_err("refused password connect");
    assert_eq!(error, "that email address and password do not match");
    assert!(config.load().expect("config").gateways.is_empty());
    assert_eq!(credentials.get_token("lab").expect("no token"), None);
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].target(), "/api/session");
    assert_eq!(requests[0].header("cookie"), None);
    assert_eq!(requests[0].header("authorization"), None);
}
