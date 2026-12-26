mod support;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use acornd_core::config::{
    ConfigStore, CredentialKind, FileConfigStore, GatewayConfig, MemoryConfigStore, SavedGateway,
    CONFIG_FILE_NAME,
};
use acornd_core::credentials::{CredentialStore, MemoryCredentialStore};
use acornd_core::shell::{GatewayService, GatewayState, GatewayStoreView, NOT_CONNECTED};
use support::{FakeGateway, Reply, TempDir};

const AUTH_SENTENCE: &str =
    "this console needs to know who is calling: no install token in the Authorization header";

/// A successful install-token login exchange: the fake gateway answers POST /api/session/token
/// with the session cookie the desktop stores. Tests that need a refusal check the body first.
fn token_login_reply(request: &support::Request) -> Option<Reply> {
    if request.method() != "POST" || request.target() != "/api/session/token" {
        return None;
    }
    let body: serde_json::Value =
        serde_json::from_str(request.body()).unwrap_or(serde_json::Value::Null);
    let secret = body
        .get("secret")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim();
    if secret.is_empty() {
        return Some(Reply::text(
            "400 Bad Request",
            "an install token is required",
        ));
    }
    Some(
        Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"","email":"","signedIn":true}"#,
        )
        .with_header(
            "Set-Cookie",
            &format!("acornd_session={secret}; Path=/; HttpOnly"),
        ),
    )
}

fn login_gateway<F>(handler: F) -> FakeGateway
where
    F: Fn(&support::Request) -> Reply + Send + 'static,
{
    FakeGateway::start(move |request| {
        if let Some(reply) = token_login_reply(request) {
            return reply;
        }
        handler(request)
    })
}

/// A loopback gateway that exchanges the given install tokens at /api/session/token and then
/// authenticates the session cookies they produced. Wrong organizations get the real gateway's
/// public 200 session with signedIn false and a 401 sentence from workspaces.
fn token_gateway(tokens: &[(&'static str, &'static str)]) -> FakeGateway {
    let accepted: Vec<(String, String)> = tokens
        .iter()
        .map(|(token, email)| (format!("acornd_session={token}"), (*email).to_string()))
        .collect();
    let install: Vec<(String, String)> = tokens
        .iter()
        .map(|(token, email)| ((*token).to_string(), (*email).to_string()))
        .collect();
    FakeGateway::start(move |request| {
        if request.method() == "POST" && request.target() == "/api/session/token" {
            let body: serde_json::Value =
                serde_json::from_str(request.body()).unwrap_or(serde_json::Value::Null);
            let secret = body
                .get("secret")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .trim();
            if let Some((token, email)) = install.iter().find(|(token, _)| token == secret) {
                return Reply::json(
                    "200 OK",
                    &format!(r#"{{"setup":false,"owner":"{email}","email":"","signedIn":true}}"#),
                )
                .with_header(
                    "Set-Cookie",
                    &format!("acornd_session={token}; Path=/; HttpOnly"),
                );
            }
            return Reply::text(
                "401 Unauthorized",
                "that is not this install's token: read it again with `acornd token`",
            );
        }
        let cookie = request.header("cookie").unwrap_or_default();
        let email = accepted
            .iter()
            .find(|(expected, _)| expected == &cookie)
            .map(|(_, email)| email.as_str());
        match (request.target(), email) {
            ("/api/session", Some(email)) => Reply::json(
                "200 OK",
                &format!(r#"{{"setup":false,"owner":"{email}","email":"","signedIn":true}}"#),
            ),
            ("/api/workspaces", Some(_)) => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            ("/api/workspaces/personal/state", Some(_)) => {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            ("/api/workspaces/team/status", Some(_)) => {
                Reply::json("200 OK", r#"{"status":"ready"}"#)
            }
            ("/api/session", None) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"","email":"","signedIn":false}"#,
            ),
            ("/api/workspaces", None) => Reply::text("401 Unauthorized", AUTH_SENTENCE),
            _ => Reply::text("404 Not Found", "no route"),
        }
    })
}

fn state_of(store: &GatewayStoreView, id: &str) -> GatewayState {
    store
        .gateways
        .iter()
        .find(|gateway| gateway.id == id)
        .expect("gateway row")
        .state
}

fn email_of(store: &GatewayStoreView, id: &str) -> Option<String> {
    store
        .gateways
        .iter()
        .find(|gateway| gateway.id == id)
        .and_then(|gateway| gateway.email.clone())
}

#[test]
fn connect_verifies_saves_and_activates_the_gateway() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":true,"owner":"owner@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .connect(gateway.address_without_scheme(), "  secret-token  ", None)
        .expect("connect");

    assert_eq!(info.id, "127-0-0-1");
    assert_eq!(info.name, "127.0.0.1");
    assert_eq!(info.address, gateway.address);
    assert_eq!(info.email, "owner@example.com");
    assert!(info.setup);

    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    let entry = &saved.gateways[0];
    assert_eq!(entry.id, "127-0-0-1");
    assert_eq!(entry.label.as_deref(), Some("127.0.0.1"));
    assert_eq!(entry.address, gateway.address);
    assert_eq!(saved.active_id.as_deref(), Some("127-0-0-1"));
    assert_eq!(
        credentials.get_token(&entry.id).expect("token"),
        Some("secret-token".to_string())
    );

    let json = serde_json::to_string(&info).expect("info json");
    assert!(
        !json.contains("secret-token"),
        "info leaked the token: {json}"
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[0].method(), "POST");
    assert_eq!(requests[0].target(), "/api/session/token");
    let token_body: serde_json::Value =
        serde_json::from_str(requests[0].body()).expect("token login body");
    assert_eq!(
        token_body,
        serde_json::json!({"secret": "secret-token", "client": "desktop", "label": "127.0.0.1"})
    );
    assert_eq!(requests[0].header("cookie"), None);
    assert_eq!(requests[1].target(), "/api/session");
    assert_eq!(requests[2].target(), "/api/workspaces");
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn connect_label_sets_the_name_and_keeps_the_id_for_the_same_address() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .connect(&gateway.address, "secret-token", Some("  Studio  "))
        .expect("connect with label");
    assert_eq!(info.id, "studio");
    assert_eq!(info.name, "Studio");
    let saved = config.load().expect("config");
    assert_eq!(saved.active_id.as_deref(), Some("studio"));
    assert_eq!(saved.gateways[0].id, "studio");
    assert_eq!(saved.gateways[0].label.as_deref(), Some("Studio"));
    assert_eq!(
        credentials.get_token("studio").expect("token"),
        Some("secret-token".to_string())
    );

    let renamed = service
        .connect(&gateway.address, "rotated-token", Some("Renamed"))
        .expect("reconnect with a new label");
    assert_eq!(renamed.id, "studio");
    assert_eq!(renamed.name, "Renamed");
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].id, "studio");
    assert_eq!(saved.gateways[0].label.as_deref(), Some("Renamed"));
    assert_eq!(
        credentials.get_token("studio").expect("token"),
        Some("rotated-token".to_string())
    );

    let kept = service
        .connect(&gateway.address, "third-token", None)
        .expect("reconnect without a label");
    assert_eq!(kept.id, "studio");
    assert_eq!(kept.name, "Renamed");
    assert_eq!(config.load().expect("config").gateways[0].id, "studio");
}

#[test]
fn connect_blank_label_keeps_the_derived_host_label() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":true,"owner":"","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());

    let info = service
        .connect(&gateway.address, "secret-token", Some("   "))
        .expect("connect with blank label");
    assert_eq!(info.id, "127-0-0-1");
    assert_eq!(info.name, "127.0.0.1");
}

#[test]
fn list_workspaces_and_workspace_status_preserve_json() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[{"name":"personal","status":"running","stage":"ready","running":true}],"engines":[]}"#,
        ),
        "/api/workspaces/team/status" => Reply::json(
            "200 OK",
            r#"{"status":"starting","stage":"sandbox","since":1765800012345,"error":"waiting for image"}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", None)
        .expect("connect");

    let workspaces = service.list_workspaces().expect("workspaces");
    assert_eq!(workspaces["workspacesDir"], "/srv/ws");
    assert_eq!(workspaces["workspaces"][0]["status"], "running");
    assert_eq!(workspaces["workspaces"][0]["stage"], "ready");
    let status = service.workspace_status("team").expect("status");
    assert_eq!(
        status,
        serde_json::json!({
            "status": "starting",
            "stage": "sandbox",
            "since": 1765800012345_u64,
            "error": "waiting for image"
        })
    );

    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec![
            "/api/session/token",
            "/api/session",
            "/api/workspaces",
            "/api/workspaces",
            "/api/workspaces/team/status",
        ]
    );
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn workspace_commands_require_a_connection() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(service.list_workspaces(), Err(NOT_CONNECTED.to_string()));
    assert_eq!(
        service.workspace_status("personal"),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn workspace_commands_preserve_the_gateway_refusal_sentence() {
    let sentence =
        "this console needs to know who is calling: no install token in the Authorization header";
    let fail = Arc::new(AtomicBool::new(false));
    let handler_fail = fail.clone();
    let gateway = login_gateway(move |request| {
        if handler_fail.load(Ordering::SeqCst) {
            return Reply::text("401 Unauthorized", sentence);
        }
        match request.target() {
            "/api/session" => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
            ),
            "/api/workspaces" => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", None)
        .expect("connect");
    fail.store(true, Ordering::SeqCst);

    assert_eq!(
        service.list_workspaces().expect_err("list refused"),
        sentence
    );
    assert_eq!(
        service
            .workspace_status("team")
            .expect_err("status refused"),
        sentence
    );
}

#[test]
fn connect_refusal_keeps_the_gateway_sentence_and_saves_nothing() {
    let sentence = "that is not this install's token: read it again with `acornd token`";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials);

    let error = service
        .connect(&gateway.address, "wrong-token", None)
        .expect_err("refused");
    assert_eq!(error, sentence);
    assert_eq!(config.load().expect("config"), GatewayConfig::default());
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method(), "POST");
    assert_eq!(requests[0].target(), "/api/session/token");
    let body: serde_json::Value =
        serde_json::from_str(requests[0].body()).expect("token login body");
    assert_eq!(body["secret"], "wrong-token");
    assert_eq!(requests[0].header("cookie"), None);
}

#[test]
fn connect_rejects_public_session_200_when_workspaces_is_401() {
    let sentence =
        "this console needs to know who is calling: no install token in the Authorization header";
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":false}"#,
        ),
        "/api/workspaces" => Reply::text("401 Unauthorized", sentence),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let error = service
        .connect(&gateway.address, "wrong-token", None)
        .expect_err("refused");
    assert_eq!(error, sentence);
    assert_eq!(config.load().expect("config"), GatewayConfig::default());
    assert_eq!(credentials.get_token("127-0-0-1").expect("token"), None);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec!["/api/session/token", "/api/session", "/api/workspaces"]
    );
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

#[test]
fn restore_rejects_public_session_200_when_workspaces_is_401_and_clears_active() {
    let sentence =
        "this console needs to know who is calling: no install token in the Authorization header";
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        match (request.method(), request.target()) {
            ("POST", "/api/session/token") => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
            )
            .with_header("Set-Cookie", "acornd_session=good-token; Path=/; HttpOnly"),
            ("GET", "/api/session") if cookie.as_deref() == Some("acornd_session=good-token") => {
                Reply::json(
                    "200 OK",
                    r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
                )
            }
            ("GET", "/api/session") => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":false}"#,
            ),
            ("GET", "/api/workspaces")
                if cookie.as_deref() == Some("acornd_session=good-token") =>
            {
                Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
            }
            ("GET", "/api/workspaces") => Reply::text("401 Unauthorized", sentence),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .connect(&gateway.address, "good-token", None)
        .expect("connect");
    assert_eq!(info.id, "127-0-0-1");
    credentials
        .set_token("127-0-0-1", "wrong-token")
        .expect("overwrite token");

    let error = service.restore().expect_err("restore rejected");
    assert_eq!(error, sentence);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].id, "127-0-0-1");
    assert_eq!(saved.active_id.as_deref(), Some("127-0-0-1"));

    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec![
            "/api/session/token",
            "/api/session",
            "/api/workspaces",
            "/api/session",
            "/api/workspaces",
        ]
    );
    assert_eq!(
        requests[3].header("cookie").as_deref(),
        Some("acornd_session=wrong-token")
    );
    assert_eq!(
        requests[4].header("cookie").as_deref(),
        Some("acornd_session=wrong-token")
    );
}

#[test]
fn connect_checks_address_and_token_before_any_request() {
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config, credentials);

    assert_eq!(
        service.connect("  ", "secret-token", None),
        Err(acornd_core::shell::NO_ADDRESS.to_string())
    );
    assert_eq!(
        service.connect("127.0.0.1:1", "  ", None),
        Err(acornd_core::gateway::NO_TOKEN.to_string())
    );
}

#[test]
fn connect_unreachable_returns_the_transport_sentence() {
    let address = "http://127.0.0.1:1".to_string();
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials);

    let error = service
        .connect(&address, "secret-token", None)
        .expect_err("unreachable");
    assert!(
        error.starts_with("gateway request failed:"),
        "error: {error}"
    );
    assert_eq!(config.load().expect("config"), GatewayConfig::default());
}

#[test]
fn restore_with_no_saved_gateway_returns_none() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(service.restore().expect("restore"), None);
}

#[test]
fn restore_verifies_and_serves_workspace_and_entry_pages() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"marcelo@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        "/api/workspaces/personal/state" => {
            Reply::json("200 OK", r#"{"workerUp":true,"conversations":[]}"#)
        }
        target if target.starts_with("/api/workspaces/team/conversations/7/entries") => {
            Reply::json(
                "200 OK",
                r#"{"entries":[{"id":42}],"next":"41","hasMore":true}"#,
            )
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "coding".to_string(),
                label: Some("Coding".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("coding".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("coding", "secret-token")
        .expect("save token");
    let service = GatewayService::new(config, credentials);

    let info = service.restore().expect("restore").expect("saved gateway");
    assert_eq!(info.id, "coding");
    assert_eq!(info.name, "Coding");
    assert_eq!(info.address, gateway.address);
    assert_eq!(info.email, "marcelo@example.com");
    assert!(!info.setup);

    let state = service.load_workspace("personal").expect("state");
    assert_eq!(state["workerUp"], true);

    let older = service
        .load_entries("team", "7", Some("41"), 50)
        .expect("older page");
    assert_eq!(older["entries"][0]["id"], 42);
    let default_limit = service
        .load_entries("team", "7", None, 0)
        .expect("default page");
    assert_eq!(default_limit["hasMore"], true);
    let capped = service
        .load_entries("team", "7", None, 500)
        .expect("capped page");
    assert_eq!(capped["next"], "41");

    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec![
            "/api/session",
            "/api/workspaces",
            "/api/workspaces/personal/state",
            "/api/workspaces/team/conversations/7/entries?before=41&limit=50",
            "/api/workspaces/team/conversations/7/entries?limit=50",
            "/api/workspaces/team/conversations/7/entries?limit=100",
        ]
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn restore_rejected_token_returns_the_gateway_sentence_and_stays_disconnected() {
    let sentence = "that is not this install's token: read it again with `acornd token`";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "coding".to_string(),
                label: Some("Coding".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("coding".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("coding", "wrong-token")
        .expect("save token");
    let service = GatewayService::new(config, credentials);

    let error = service.restore().expect_err("rejected");
    assert_eq!(error, sentence);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn restore_missing_token_reports_the_keychain_miss() {
    let config = MemoryConfigStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "coding".to_string(),
                label: Some("Coding".to_string()),
                address: "http://127.0.0.1:1".to_string(),
                credential: CredentialKind::Token,
            }],
            active_id: Some("coding".to_string()),
        })
        .expect("save config");
    let service = GatewayService::new(config, MemoryCredentialStore::new());

    let error = service.restore().expect_err("missing token");
    assert!(error.contains("no saved session"), "error: {error}");
}

#[test]
fn forget_clears_the_config_keychain_token_and_active_client() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"marcelo@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway.address, "secret-token", None)
        .expect("connect");
    let saved = config.load().expect("config");
    let id = saved.gateways[0].id.clone();

    service.forget().expect("forget");

    assert_eq!(config.load().expect("config"), GatewayConfig::default());
    assert_eq!(credentials.get_token(&id).expect("token"), None);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(service.restore().expect("restore"), None);
    assert_eq!(gateway.requests().len(), 3);
}

#[test]
fn file_config_store_persists_only_the_saved_metadata() {
    let temp = TempDir::new("acornd-config");
    let path = temp.path().join("nested").join(CONFIG_FILE_NAME);
    let store = FileConfigStore::new(path.clone());

    assert_eq!(
        store.load().expect("empty config"),
        GatewayConfig::default()
    );

    let config = GatewayConfig {
        gateways: vec![SavedGateway {
            id: "coding".to_string(),
            label: Some("Coding".to_string()),
            address: "https://coding.example.test".to_string(),
            credential: CredentialKind::Token,
        }],
        active_id: Some("coding".to_string()),
    };
    store.save(&config).expect("save");
    let text = std::fs::read_to_string(&path).expect("read file");
    assert!(text.contains("coding.example.test"));
    assert!(!text.contains("secret-token"));
    assert!(!text.contains("token"));
    assert_eq!(store.load().expect("load"), config);

    store.clear().expect("clear");
    assert!(!path.exists());
    assert_eq!(
        store.load().expect("empty after clear"),
        GatewayConfig::default()
    );
    store.clear().expect("clear missing is ok");
}

#[test]
fn connecting_two_gateways_keeps_both_configs_tokens_and_store_shape() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info_a = service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    assert_eq!(info_a.id, "alpha");
    assert_eq!(info_a.name, "Alpha");
    assert_eq!(info_a.email, "a@example.com");

    let info_b = service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");
    assert_eq!(info_b.id, "beta");
    assert_eq!(info_b.name, "Beta");
    assert_eq!(info_b.email, "b@example.com");

    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.gateways[0].id, "alpha");
    assert_eq!(saved.gateways[1].id, "beta");
    assert_eq!(saved.active_id.as_deref(), Some("beta"));
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );

    let store = service.gateways_state().expect("store");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(email_of(&store, "alpha").as_deref(), Some("a@example.com"));
    assert_eq!(email_of(&store, "beta").as_deref(), Some("b@example.com"));

    let store_value = serde_json::to_value(&store).expect("store json");
    assert_eq!(store_value["activeId"], "beta");
    assert_eq!(store_value["gateways"][0]["state"], "saved");
    assert_eq!(store_value["gateways"][1]["state"], "connected");
    assert_eq!(store_value["gateways"][1]["email"], "b@example.com");
    let config_json = serde_json::to_string(&saved).expect("config json");
    let store_json = serde_json::to_string(&store).expect("store json");
    let info_json = serde_json::to_string(&info_b).expect("info json");
    for token in ["token-a", "token-b"] {
        assert!(!config_json.contains(token), "config leaked token");
        assert!(!store_json.contains(token), "store leaked token");
        assert!(!info_json.contains(token), "info leaked token");
    }

    let updated_a = service
        .connect(&gateway_a.address, "token-a", Some("  Alpha Two  "))
        .expect("reconnect a");
    assert_eq!(updated_a.id, "alpha");
    assert_eq!(updated_a.name, "Alpha Two");
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.gateways[0].label.as_deref(), Some("Alpha Two"));
    assert_eq!(saved.active_id.as_deref(), Some("alpha"));
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );
}

#[test]
fn restore_emits_connecting_then_final_for_the_active_gateway() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let restarted = GatewayService::new(config.clone(), credentials.clone());
    let mut snapshots = Vec::new();
    let info = restarted
        .restore_observed(|store| snapshots.push(store.clone()))
        .expect("restore")
        .expect("active saved gateway");
    assert_eq!(info.id, "beta");
    assert_eq!(info.email, "b@example.com");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(snapshots[0].active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Connecting);
    assert_eq!(state_of(&snapshots[0], "alpha"), GatewayState::Saved);
    assert_eq!(state_of(&snapshots[1], "beta"), GatewayState::Connected);
    assert_eq!(
        email_of(&snapshots[1], "beta").as_deref(),
        Some("b@example.com")
    );
    assert_eq!(state_of(&snapshots[1], "alpha"), GatewayState::Saved);
    assert!(restarted.load_workspace("personal").is_ok());

    let fresh = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    let mut empty_snapshots = Vec::new();
    assert_eq!(
        fresh
            .restore_observed(|store| empty_snapshots.push(store.clone()))
            .expect("empty restore"),
        None
    );
    assert_eq!(empty_snapshots.len(), 1);
    assert!(empty_snapshots[0].gateways.is_empty());
    assert_eq!(empty_snapshots[0].active_id, None);
}

#[test]
fn restore_failure_sets_state_and_keeps_other_gateways_and_their_tokens() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");
    credentials
        .set_token("beta", "wrong-token")
        .expect("corrupt token");

    let restarted = GatewayService::new(config.clone(), credentials.clone());
    let mut snapshots = Vec::new();
    let error = restarted
        .restore_observed(|store| snapshots.push(store.clone()))
        .expect_err("rejected restore");
    assert_eq!(error, AUTH_SENTENCE);
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Connecting);
    assert_eq!(state_of(&snapshots[1], "beta"), GatewayState::Unauthorized);
    assert_eq!(state_of(&snapshots[1], "alpha"), GatewayState::Saved);
    assert_eq!(snapshots[1].active_id.as_deref(), Some("beta"));
    assert_eq!(
        restarted.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.active_id.as_deref(), Some("beta"));
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );
}

#[test]
fn switch_success_failure_and_offline_states_and_no_stale_active_client() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let mut snapshots = Vec::new();
    let store = service
        .switch_gateway_observed("alpha", |snapshot| snapshots.push(snapshot.clone()))
        .expect("switch alpha");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(snapshots[0].active_id.as_deref(), Some("alpha"));
    assert_eq!(state_of(&snapshots[0], "alpha"), GatewayState::Connecting);
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Saved);
    assert_eq!(store, *snapshots.last().expect("final"));
    assert_eq!(store.active_id.as_deref(), Some("alpha"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Connected);
    assert_eq!(email_of(&store, "alpha").as_deref(), Some("a@example.com"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Saved);
    assert!(service.load_workspace("personal").is_ok());
    assert_eq!(
        gateway_a
            .requests()
            .last()
            .and_then(|request| request.header("cookie"))
            .as_deref(),
        Some("acornd_session=token-a")
    );

    credentials
        .set_token("beta", "wrong-token")
        .expect("corrupt beta");
    let mut rejected_snapshots = Vec::new();
    let store = service
        .switch_gateway_observed("beta", |snapshot| rejected_snapshots.push(snapshot.clone()))
        .expect("switch failure still returns store");
    assert_eq!(rejected_snapshots.len(), 2);
    assert_eq!(
        state_of(&rejected_snapshots[0], "beta"),
        GatewayState::Connecting
    );
    assert_eq!(
        state_of(&rejected_snapshots[0], "alpha"),
        GatewayState::Saved
    );
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Unauthorized);
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.active_id.as_deref(), Some("beta"));
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );

    let closed = "http://127.0.0.1:1".to_string();
    let mut offline_config = config.load().expect("config");
    offline_config.gateways.push(SavedGateway {
        id: "gone".to_string(),
        label: Some("Gone".to_string()),
        address: closed,
        credential: CredentialKind::Token,
    });
    config.save(&offline_config).expect("save offline gateway");
    credentials
        .set_token("gone", "token-gone")
        .expect("save offline token");
    let store = service.switch_gateway("gone").expect("offline switch");
    assert_eq!(store.active_id.as_deref(), Some("gone"));
    assert_eq!(state_of(&store, "gone"), GatewayState::Offline);
    assert_eq!(state_of(&store, "beta"), GatewayState::Unauthorized);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let error = service
        .switch_gateway("missing")
        .expect_err("unknown switch");
    assert!(error.contains("no saved gateway missing"));
}

#[test]
fn check_gateway_keeps_active_id_and_active_client_untouched() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let store = service.check_gateway("alpha").expect("check alpha");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(email_of(&store, "alpha").as_deref(), Some("a@example.com"));
    assert!(service.load_workspace("personal").is_ok());
    assert_eq!(
        gateway_b
            .requests()
            .last()
            .and_then(|request| request.header("cookie"))
            .as_deref(),
        Some("acornd_session=token-b")
    );

    let store = service.check_gateway("beta").expect("check beta");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert!(service.load_workspace("personal").is_ok());

    credentials
        .set_token("alpha", "wrong-token")
        .expect("corrupt alpha");
    let store = service
        .check_gateway("alpha")
        .expect("failed check is state");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Unauthorized);
    assert!(service.load_workspace("personal").is_ok());

    credentials
        .set_token("beta", "wrong-token")
        .expect("corrupt beta");
    let store = service
        .check_gateway("beta")
        .expect("failed active check is state");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Unauthorized);
    assert_eq!(state_of(&store, "alpha"), GatewayState::Unauthorized);
    assert!(service.load_workspace("personal").is_ok());

    // Port 1 is never a test listener: unlike a freshly dropped ephemeral port, no parallel
    // test can take it between the drop and the check.
    let closed = "http://127.0.0.1:1".to_string();
    let offline_config = GatewayConfig {
        gateways: vec![SavedGateway {
            id: "gone".to_string(),
            label: Some("Gone".to_string()),
            address: closed,
            credential: CredentialKind::Token,
        }],
        active_id: Some("gone".to_string()),
    };
    let offline_config_store = MemoryConfigStore::new();
    offline_config_store
        .save(&offline_config)
        .expect("save offline config");
    let offline_credentials = MemoryCredentialStore::new();
    offline_credentials
        .set_token("gone", "token-gone")
        .expect("token");
    let offline_service = GatewayService::new(offline_config_store, offline_credentials);
    let store = offline_service
        .check_gateway("gone")
        .expect("offline check is state");
    assert_eq!(store.active_id.as_deref(), Some("gone"));
    assert_eq!(state_of(&store, "gone"), GatewayState::Offline);
    let error = offline_service
        .check_gateway("missing")
        .expect_err("unknown check");
    assert!(error.contains("no saved gateway missing"));
}

#[test]
fn update_gateway_updates_labels_and_inactive_address_without_reconnect() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_a2 = token_gateway(&[("token-a", "a2@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed("alpha", Some("  Alpha Renamed  "), None, |snapshot| {
            snapshots.push(snapshot.clone())
        })
        .expect("rename alpha");
    assert_eq!(snapshots.len(), 1);
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "alpha")
            .expect("alpha")
            .name,
        "Alpha Renamed"
    );
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(
        config.load().expect("config").gateways[0].label.as_deref(),
        Some("Alpha Renamed")
    );

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed("alpha", None, Some(&gateway_a2.address), |snapshot| {
            snapshots.push(snapshot.clone())
        })
        .expect("move inactive alpha");
    assert_eq!(snapshots.len(), 1);
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(email_of(&store, "alpha").as_deref(), Some("a@example.com"));
    assert!(gateway_a2.requests().is_empty());
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways[0].address, gateway_a2.address);
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );
    assert!(service.load_workspace("personal").is_ok());

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed(
            "beta",
            Some(" Beta Renamed "),
            Some(&gateway_b.address),
            |snapshot| snapshots.push(snapshot.clone()),
        )
        .expect("rename active beta");
    assert_eq!(snapshots.len(), 1);
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert!(service.load_workspace("personal").is_ok());

    let error = service
        .update_gateway("alpha", None, Some("   "))
        .expect_err("empty address");
    assert_eq!(error, acornd_core::shell::NO_ADDRESS.to_string());
    let error = service
        .update_gateway("missing", Some("Nope"), None)
        .expect_err("unknown update");
    assert!(error.contains("no saved gateway missing"));
}

#[test]
fn update_active_address_reconnects_and_clears_client_on_failure() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let gateway_c = token_gateway(&[("token-b", "c@example.com")]);
    let gateway_d = token_gateway(&[("other-token", "d@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed(
            "beta",
            None,
            Some(gateway_c.address_without_scheme()),
            |snapshot| snapshots.push(snapshot.clone()),
        )
        .expect("move active beta");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Connecting);
    assert_eq!(snapshots[0].active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(email_of(&store, "beta").as_deref(), Some("c@example.com"));
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert!(service.load_workspace("personal").is_ok());
    assert_eq!(
        gateway_c
            .requests()
            .last()
            .and_then(|request| request.header("cookie"))
            .as_deref(),
        Some("acornd_session=token-b")
    );
    assert_eq!(
        config.load().expect("config").gateways[1].address,
        gateway_c.address
    );
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed("beta", None, Some(&gateway_d.address), |snapshot| {
            snapshots.push(snapshot.clone())
        })
        .expect("active reconnect failure is state");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Connecting);
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Unauthorized);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        config.load().expect("config").gateways[1].address,
        gateway_d.address
    );
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );

    let closed = "http://127.0.0.1:1".to_string();
    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed("beta", None, Some(&closed), |snapshot| {
            snapshots.push(snapshot.clone())
        })
        .expect("active reconnect offline is state");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&store, "beta"), GatewayState::Offline);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn replace_token_verifies_before_saving_and_updates_state() {
    let gateway_a = token_gateway(&[
        ("token-a", "old-a@example.com"),
        ("token-a-new", "new-a@example.com"),
    ]);
    let gateway_b = token_gateway(&[
        ("token-b", "old-b@example.com"),
        ("token-b-new", "new-b@example.com"),
    ]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");

    let error = service
        .replace_token("alpha", "bad-token")
        .expect_err("inactive refused");
    assert_eq!(
        error,
        "that is not this install's token: read it again with `acornd token`"
    );
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );
    let store = service.gateways_state().expect("store");
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(
        email_of(&store, "alpha").as_deref(),
        Some("old-a@example.com")
    );
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "beta").as_deref(),
        Some("old-b@example.com")
    );

    let error = service
        .replace_token("beta", "bad-token")
        .expect_err("active refused");
    assert_eq!(
        error,
        "that is not this install's token: read it again with `acornd token`"
    );
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );
    let store = service.gateways_state().expect("store");
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "beta").as_deref(),
        Some("old-b@example.com")
    );
    assert!(service.load_workspace("personal").is_ok());

    let store = service
        .replace_token("alpha", "  token-a-new  ")
        .expect("replace inactive");
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a-new".to_string())
    );
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(
        email_of(&store, "alpha").as_deref(),
        Some("new-a@example.com")
    );
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert!(service.load_workspace("personal").is_ok());

    let store = service
        .replace_token("beta", "token-b-new")
        .expect("replace active");
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b-new".to_string())
    );
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "beta").as_deref(),
        Some("new-b@example.com")
    );
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a-new".to_string())
    );
    assert!(service.load_workspace("personal").is_ok());
    assert_eq!(
        gateway_b
            .requests()
            .last()
            .and_then(|request| request.header("cookie"))
            .as_deref(),
        Some("acornd_session=token-b-new")
    );

    let error = service
        .replace_token("missing", "token")
        .expect_err("unknown replace");
    assert!(error.contains("no saved gateway missing"));
    let error = service
        .replace_token("alpha", "   ")
        .expect_err("empty token");
    assert_eq!(error, acornd_core::gateway::NO_TOKEN.to_string());
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a-new".to_string())
    );
    let store_json = serde_json::to_string(&store).expect("store json");
    for token in ["token-a-new", "token-b-new"] {
        assert!(!store_json.contains(token), "store leaked token");
    }
}

#[test]
fn forget_active_picks_first_remaining_and_only_deletes_that_token() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let gateway_c = token_gateway(&[("token-c", "c@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");
    service
        .connect(&gateway_c.address, "token-c", Some("Gamma"))
        .expect("connect c");

    let mut snapshots = Vec::new();
    let store = service
        .forget_gateway_observed("alpha", |snapshot| snapshots.push(snapshot.clone()))
        .expect("forget inactive");
    assert_eq!(snapshots.len(), 1);
    assert_eq!(store.active_id.as_deref(), Some("gamma"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Saved);
    assert_eq!(state_of(&store, "gamma"), GatewayState::Connected);
    assert!(store.gateways.iter().all(|gateway| gateway.id != "alpha"));
    assert_eq!(credentials.get_token("alpha").expect("token a"), None);
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );
    assert_eq!(
        credentials.get_token("gamma").expect("token c"),
        Some("token-c".to_string())
    );
    assert!(service.load_workspace("personal").is_ok());

    let mut snapshots = Vec::new();
    let store = service
        .forget_gateway_observed("gamma", |snapshot| snapshots.push(snapshot.clone()))
        .expect("forget active");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(snapshots[0].active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&snapshots[0], "beta"), GatewayState::Connecting);
    assert!(snapshots[0]
        .gateways
        .iter()
        .all(|gateway| gateway.id != "gamma"));
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(email_of(&store, "beta").as_deref(), Some("b@example.com"));
    assert_eq!(credentials.get_token("gamma").expect("token c"), None);
    assert_eq!(
        credentials.get_token("beta").expect("token b"),
        Some("token-b".to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].id, "beta");
    assert_eq!(saved.active_id.as_deref(), Some("beta"));
    assert!(service.load_workspace("personal").is_ok());
    assert_eq!(
        gateway_b
            .requests()
            .last()
            .and_then(|request| request.header("cookie"))
            .as_deref(),
        Some("acornd_session=token-b")
    );

    let mut snapshots = Vec::new();
    let store = service
        .forget_gateway_observed("beta", |snapshot| snapshots.push(snapshot.clone()))
        .expect("forget last active");
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].active_id, None);
    assert!(store.gateways.is_empty());
    assert_eq!(store.active_id, None);
    assert_eq!(credentials.get_token("beta").expect("token b"), None);
    assert_eq!(config.load().expect("config"), GatewayConfig::default());
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let error = service
        .forget_gateway("missing")
        .expect_err("unknown forget");
    assert!(error.contains("no saved gateway missing"));
}

#[test]
fn forget_active_keeps_remaining_token_when_verification_fails() {
    let gateway_a = token_gateway(&[("token-a", "a@example.com")]);
    let gateway_b = token_gateway(&[("token-b", "b@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect a");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect b");
    credentials
        .set_token("alpha", "wrong-token")
        .expect("corrupt alpha");

    let mut snapshots = Vec::new();
    let store = service
        .forget_gateway_observed("beta", |snapshot| snapshots.push(snapshot.clone()))
        .expect("forget active with rejected remainder");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&snapshots[0], "alpha"), GatewayState::Connecting);
    assert_eq!(store.active_id.as_deref(), Some("alpha"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Unauthorized);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(credentials.get_token("beta").expect("token b"), None);
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("wrong-token".to_string())
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].id, "alpha");
    assert_eq!(saved.active_id.as_deref(), Some("alpha"));
}

#[test]
fn provider_commands_require_a_connection() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(
        service.provider_catalog("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(service.provider_allowlist(), Err(NOT_CONNECTED.to_string()));
    assert_eq!(
        service.set_provider_allowlist("openai", &["gpt-4o".to_string()]),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.start_provider_login("personal", "openai", "oauth"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.provider_logout("personal", "openai"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.refresh_providers("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.answer_provider_auth("personal", "auth-7", "p1", "value", false),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.cancel_provider_auth("personal", "auth-7"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.set_install_default_model("openai", "gpt-4o"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.set_install_default_thinking("high"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.set_install_default_agent("coder"),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn provider_commands_wrap_the_active_client() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/providers/login") => {
            Reply::json("202 Accepted", r#"{"authId":"auth-9"}"#)
        }
        target => Reply::json("200 OK", &format!(r#"{{"target":"{target}"}}"#)),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");
    let models = vec!["gpt-4o".to_string()];

    assert_eq!(
        service.provider_catalog("team room").expect("catalog")["target"],
        "/api/providers/catalog?workspace=team%20room"
    );
    assert_eq!(
        service.provider_allowlist().expect("allowlist")["target"],
        "/api/providers/allowlist"
    );
    assert_eq!(
        service
            .set_provider_allowlist("openai", &models)
            .expect("set allowlist")["target"],
        "/api/providers/allowlist"
    );
    assert_eq!(
        service
            .start_provider_login("team room", "openai", "oauth")
            .expect("login"),
        "auth-9"
    );
    assert_eq!(
        service
            .provider_logout("team room", "openai")
            .expect("logout")["target"],
        "/api/workspaces/team%20room/providers/logout"
    );
    assert_eq!(
        service.refresh_providers("team room").expect("refresh")["target"],
        "/api/workspaces/team%20room/providers/refresh"
    );
    assert_eq!(
        service
            .answer_provider_auth("team room", "auth-9", "p1", "value", false)
            .expect("answer")["target"],
        "/api/workspaces/team%20room/auth/answer"
    );
    assert_eq!(
        service
            .cancel_provider_auth("team room", "auth-9")
            .expect("cancel")["target"],
        "/api/workspaces/team%20room/auth/cancel"
    );
    assert_eq!(
        service
            .set_install_default_model("openai", "gpt-4o")
            .expect("default model")["target"],
        "/api/defaults/model"
    );
    assert_eq!(
        service
            .set_install_default_thinking("high")
            .expect("default thinking")["target"],
        "/api/defaults/thinking"
    );
    assert_eq!(
        service
            .set_install_default_agent("coder")
            .expect("default agent")["target"],
        "/api/defaults/agent"
    );
}

#[test]
fn conversation_commands_require_a_connection() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(
        service.create_conversation("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.select_conversation("personal", "c1"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.send_message("personal", "c1", "hello", None, &[]),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.upload_attachment("personal", "notes.txt", "text/plain", b"hi"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.withdraw_submission("personal", "c1", "s1"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.abort_conversation("personal", "c1"),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn conversation_commands_wrap_the_active_client() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/messages") => {
            Reply::json("202 Accepted", r#"{"status":"accepted"}"#)
        }
        target if target.ends_with("/abort") => Reply::json("200 OK", r#"{"status":"aborted"}"#),
        target => Reply::json("200 OK", &format!(r#"{{"target":"{target}"}}"#)),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    assert_eq!(
        service.create_conversation("team room").expect("create")["target"],
        "/api/workspaces/team%20room/conversations"
    );
    assert_eq!(
        service
            .select_conversation("team room", "conv/7")
            .expect("select")["target"],
        "/api/workspaces/team%20room/conversations/conv%2F7/select"
    );
    assert_eq!(
        service
            .send_message("team room", "conv/7", "hello", None, &[])
            .expect("send"),
        serde_json::json!({"status": "accepted"})
    );
    assert_eq!(
        service
            .abort_conversation("team room", "conv/7")
            .expect("abort"),
        serde_json::json!({"status": "aborted"})
    );
}

/// A loopback gateway that authenticates only via the `acornd_session` cookie.
fn cookie_gateway(cookies: &[(&'static str, &'static str)]) -> FakeGateway {
    let accepted: Vec<(String, String)> = cookies
        .iter()
        .map(|(cookie, email)| (format!("acornd_session={cookie}"), (*email).to_string()))
        .collect();
    FakeGateway::start(move |request| {
        let cookie = request.header("cookie").unwrap_or_default();
        let email = accepted
            .iter()
            .find(|(expected, _)| expected == &cookie)
            .map(|(_, email)| email.as_str());
        match (request.target(), email) {
            ("/api/session", Some(email)) => Reply::json(
                "200 OK",
                &format!(r#"{{"setup":false,"owner":"{email}","email":"","signedIn":true}}"#),
            ),
            ("/api/workspaces", Some(_)) => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            ("/api/workspaces/personal/state", Some(_)) => {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            ("/api/session", None) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"","email":"","signedIn":false}"#,
            ),
            ("/api/workspaces", None) => Reply::text("401 Unauthorized", AUTH_SENTENCE),
            _ => Reply::text("404 Not Found", "no route"),
        }
    })
}

#[test]
fn config_roundtrips_cookie_and_legacy_token_credentials() {
    let temp = TempDir::new("acornd-credential-config");
    let path = temp.path().join(CONFIG_FILE_NAME);
    let store = FileConfigStore::new(path.clone());

    std::fs::write(
        &path,
        r#"{
  "gateways": [
    {"id": "legacy", "label": "Legacy", "address": "http://legacy.example"}
  ],
  "activeId": "legacy"
}"#,
    )
    .expect("write legacy config");
    let legacy = store.load().expect("load legacy");
    assert_eq!(legacy.gateways.len(), 1);
    assert_eq!(legacy.gateways[0].credential, CredentialKind::Token);

    let cookie_config = GatewayConfig {
        gateways: vec![SavedGateway {
            id: "claimed".to_string(),
            label: Some("Claimed".to_string()),
            address: "https://claimed.example".to_string(),
            credential: CredentialKind::Cookie,
        }],
        active_id: Some("claimed".to_string()),
    };
    store.save(&cookie_config).expect("save cookie config");
    let text = std::fs::read_to_string(&path).expect("read cookie config");
    assert!(
        text.contains("\"credential\": \"cookie\""),
        "config: {text}"
    );
    assert!(!text.contains("session-cookie-value"));
    assert_eq!(store.load().expect("load cookie config"), cookie_config);

    let token_config = GatewayConfig {
        gateways: vec![SavedGateway {
            id: "coding".to_string(),
            label: Some("Coding".to_string()),
            address: "https://coding.example".to_string(),
            credential: CredentialKind::Token,
        }],
        active_id: Some("coding".to_string()),
    };
    store.save(&token_config).expect("save token config");
    let text = std::fs::read_to_string(&path).expect("read token config");
    assert!(!text.contains("credential"), "config: {text}");
    assert!(!text.contains("token"), "config: {text}");
    assert_eq!(store.load().expect("load token config"), token_config);
}

#[test]
fn restore_and_check_cookie_gateway_send_cookie_header_not_bearer() {
    let gateway = cookie_gateway(&[("cookie-a", "cookie-a@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "cook".to_string(),
                label: Some("Cook".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("cook".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("cook", "cookie-a")
        .expect("save cookie");
    let service = GatewayService::new(config, credentials);

    let info = service.restore().expect("restore").expect("gateway");
    assert_eq!(info.id, "cook");
    assert_eq!(info.email, "cookie-a@example.com");
    assert!(!info.setup);
    assert_eq!(
        service.load_workspace("personal").expect("state")["workerUp"],
        true
    );
    let store = service.check_gateway("cook").expect("check");
    assert_eq!(state_of(&store, "cook"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "cook").as_deref(),
        Some("cookie-a@example.com")
    );

    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec![
            "/api/session",
            "/api/workspaces",
            "/api/workspaces/personal/state",
            "/api/session",
            "/api/workspaces",
        ]
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-a")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn switch_between_cookie_and_token_gateways_uses_saved_kind() {
    let cookie = cookie_gateway(&[("cookie-a", "cookie@example.com")]);
    let token = token_gateway(&[("token-b", "token@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![
                SavedGateway {
                    id: "cook".to_string(),
                    label: Some("Cook".to_string()),
                    address: cookie.address.clone(),
                    credential: CredentialKind::Cookie,
                },
                SavedGateway {
                    id: "tok".to_string(),
                    label: Some("Tok".to_string()),
                    address: token.address.clone(),
                    credential: CredentialKind::Token,
                },
            ],
            active_id: Some("tok".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("cook", "cookie-a")
        .expect("save cookie");
    credentials.set_token("tok", "token-b").expect("save token");
    let service = GatewayService::new(config, credentials);

    let info = service.restore().expect("restore").expect("active token");
    assert_eq!(info.id, "tok");
    assert!(token
        .requests()
        .iter()
        .skip(1)
        .all(|request| request.header("cookie").as_deref() == Some("acornd_session=token-b")));

    let store = service.switch_gateway("cook").expect("switch cookie");
    assert_eq!(store.active_id.as_deref(), Some("cook"));
    assert_eq!(state_of(&store, "cook"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "cook").as_deref(),
        Some("cookie@example.com")
    );
    assert!(service.load_workspace("personal").is_ok());
    let cookie_requests = cookie.requests();
    assert_eq!(cookie_requests.len(), 3);
    for request in &cookie_requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-a")
        );
        assert_eq!(request.header("authorization"), None);
    }

    let store = service.switch_gateway("tok").expect("switch token");
    assert_eq!(store.active_id.as_deref(), Some("tok"));
    assert_eq!(state_of(&store, "tok"), GatewayState::Connected);
    let token_requests = token.requests();
    let last = token_requests.last().expect("token request");
    assert_eq!(
        last.header("cookie").as_deref(),
        Some("acornd_session=token-b")
    );
    assert_eq!(last.header("authorization"), None);
}

#[test]
fn update_active_cookie_address_reconnects_with_cookie_and_keeps_kind() {
    let old_gateway = cookie_gateway(&[("cookie-a", "old@example.com")]);
    let new_gateway = cookie_gateway(&[("cookie-a", "new@example.com")]);
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "cook".to_string(),
                label: Some("Cook".to_string()),
                address: old_gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("cook".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("cook", "cookie-a")
        .expect("save cookie");
    let service = GatewayService::new(config.clone(), credentials);

    let mut snapshots = Vec::new();
    let store = service
        .update_gateway_observed("cook", None, Some(&new_gateway.address), |snapshot| {
            snapshots.push(snapshot.clone())
        })
        .expect("update address");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&snapshots[0], "cook"), GatewayState::Connecting);
    assert_eq!(state_of(&store, "cook"), GatewayState::Connected);
    assert_eq!(email_of(&store, "cook").as_deref(), Some("new@example.com"));
    assert_eq!(
        config.load().expect("config").gateways[0].credential,
        CredentialKind::Cookie
    );
    assert!(service.load_workspace("personal").is_ok());
    for request in new_gateway.requests() {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-a")
        );
        assert_eq!(request.header("authorization"), None);
    }
    assert!(old_gateway.requests().is_empty());
}

#[test]
fn replace_token_upgrades_a_cookie_gateway_to_token_kind() {
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        match (request.method(), request.target(), cookie.as_deref()) {
            ("POST", "/api/session/token", _) => {
                let body: serde_json::Value =
                    serde_json::from_str(request.body()).unwrap_or(serde_json::Value::Null);
                match body.get("secret").and_then(serde_json::Value::as_str) {
                    Some("token-new") => Reply::json(
                        "200 OK",
                        r#"{"setup":false,"owner":"new@example.com","email":"","signedIn":true}"#,
                    )
                    .with_header("Set-Cookie", "acornd_session=token-new; Path=/; HttpOnly"),
                    _ => Reply::text("401 Unauthorized", "bad token"),
                }
            }
            ("GET", "/api/session", Some("acornd_session=cookie-a")) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"old@example.com","email":"","signedIn":true}"#,
            ),
            ("GET", "/api/session", Some("acornd_session=token-new")) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"new@example.com","email":"","signedIn":true}"#,
            ),
            (
                "GET",
                "/api/workspaces",
                Some("acornd_session=cookie-a" | "acornd_session=token-new"),
            ) => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
            (
                "GET",
                "/api/workspaces/personal/state",
                Some("acornd_session=cookie-a" | "acornd_session=token-new"),
            ) => Reply::json("200 OK", r#"{"workerUp":true}"#),
            ("DELETE", "/api/session", _) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"","email":"","signedIn":false}"#,
            ),
            _ => Reply::text("401 Unauthorized", AUTH_SENTENCE),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![
                SavedGateway {
                    id: "cook".to_string(),
                    label: Some("Cook".to_string()),
                    address: gateway.address.clone(),
                    credential: CredentialKind::Cookie,
                },
                SavedGateway {
                    id: "other".to_string(),
                    label: Some("Other".to_string()),
                    address: "http://127.0.0.1:1".to_string(),
                    credential: CredentialKind::Token,
                },
            ],
            active_id: Some("cook".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("cook", "cookie-a")
        .expect("save cookie");
    credentials
        .set_token("other", "other-token")
        .expect("save other token");
    let service = GatewayService::new(config.clone(), credentials.clone());
    service.restore().expect("restore").expect("cookie gateway");

    let error = service
        .replace_token("cook", "bad-token")
        .expect_err("bad token refused");
    assert_eq!(error, "bad token");
    assert_eq!(
        credentials.get_token("cook").expect("cookie"),
        Some("cookie-a".to_string())
    );
    assert_eq!(
        config.load().expect("config").gateways[0].credential,
        CredentialKind::Cookie
    );

    let store = service.replace_token("cook", "token-new").expect("replace");
    assert_eq!(state_of(&store, "cook"), GatewayState::Connected);
    assert_eq!(email_of(&store, "cook").as_deref(), Some("new@example.com"));
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways[0].credential, CredentialKind::Cookie);
    assert_eq!(
        credentials.get_token("cook").expect("token"),
        Some("token-new".to_string())
    );
    assert_eq!(
        credentials.get_token("other").expect("other token"),
        Some("other-token".to_string())
    );

    let before = gateway.requests().len();
    assert!(service.load_workspace("personal").is_ok());
    let requests = gateway.requests();
    let last = requests.last().expect("state request");
    assert_eq!(requests.len(), before + 1);
    assert_eq!(
        last.header("cookie").as_deref(),
        Some("acornd_session=token-new")
    );
    assert_eq!(last.header("authorization"), None);
}

#[test]
fn claim_saves_cookie_gateway_upserts_address_keeps_others_and_leaks_no_secret() {
    const CLAIM_COOKIE: &str = "claim-cookie-secret";
    let gateway = FakeGateway::start(|request| {
        let cookie = request.header("cookie");
        let cookie_ok = cookie.as_deref() == Some("acornd_session=claim-cookie-secret");
        match (request.method(), request.target(), cookie_ok) {
            ("POST", "/api/setup/claim", _) => Reply::json(
                "200 OK",
                r#"{"email":"owner@example.com","name":"Owner Name"}"#,
            )
            .with_header(
                "Set-Cookie",
                "acornd_session=claim-cookie-secret; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax",
            ),
            ("GET", "/api/session", true) => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"owner@example.com","signedIn":true}"#,
            ),
            ("GET", "/api/workspaces", true) => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            ("GET", "/api/workspaces/personal/state", true) => {
                Reply::json("200 OK", r#"{"workerUp":true}"#)
            }
            _ => Reply::text("401 Unauthorized", AUTH_SENTENCE),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![
                SavedGateway {
                    id: "alpha".to_string(),
                    label: Some("Alpha".to_string()),
                    address: "http://127.0.0.1:1".to_string(),
                    credential: CredentialKind::Token,
                },
                SavedGateway {
                    id: "beta".to_string(),
                    label: Some("Beta".to_string()),
                    address: gateway.address.clone(),
                    credential: CredentialKind::Token,
                },
            ],
            active_id: Some("alpha".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("alpha", "token-a")
        .expect("save alpha token");
    credentials
        .set_token("beta", "old-token")
        .expect("save beta token");
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .claim(
            &gateway.address,
            "ABCD-EFGH",
            "owner@example.com",
            "Owner Name",
            "a long enough password",
        )
        .expect("claim");
    assert_eq!(info.id, "beta");
    assert_eq!(info.name, "Beta");
    assert_eq!(info.address, gateway.address);
    assert_eq!(info.email, "owner@example.com");
    assert!(!info.setup);

    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.active_id.as_deref(), Some("beta"));
    assert_eq!(saved.gateways[0].id, "alpha");
    assert_eq!(saved.gateways[0].credential, CredentialKind::Token);
    assert_eq!(saved.gateways[0].label.as_deref(), Some("Alpha"));
    assert_eq!(saved.gateways[1].id, "beta");
    assert_eq!(saved.gateways[1].label.as_deref(), Some("Beta"));
    assert_eq!(saved.gateways[1].credential, CredentialKind::Cookie);
    assert_eq!(
        credentials.get_token("alpha").expect("alpha token"),
        Some("token-a".to_string())
    );
    assert_eq!(
        credentials.get_token("beta").expect("beta cookie"),
        Some(CLAIM_COOKIE.to_string())
    );

    let store = service.gateways_state().expect("store");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(state_of(&store, "alpha"), GatewayState::Saved);
    assert_eq!(state_of(&store, "beta"), GatewayState::Connected);
    assert_eq!(
        email_of(&store, "beta").as_deref(),
        Some("owner@example.com")
    );
    assert_eq!(
        service.load_workspace("personal").expect("state")["workerUp"],
        true
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[0].method(), "POST");
    assert_eq!(requests[0].target(), "/api/setup/claim");
    assert_eq!(requests[0].header("authorization"), None);
    assert_eq!(requests[0].header("cookie"), None);
    let body: serde_json::Value =
        serde_json::from_str(requests[0].body()).expect("claim body json");
    assert_eq!(
        body,
        serde_json::json!({
            "code": "ABCD-EFGH",
            "email": "owner@example.com",
            "name": "Owner Name",
            "password": "a long enough password",
            "client": "desktop",
            "label": "Beta"
        })
    );
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=claim-cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }

    for json in [
        serde_json::to_string(&info).expect("info json"),
        serde_json::to_string(&store).expect("store json"),
        serde_json::to_string(&saved).expect("config json"),
    ] {
        for secret in [CLAIM_COOKIE, "token-a", "old-token"] {
            assert!(!json.contains(secret), "json leaked {secret}: {json}");
        }
    }
}

#[test]
fn claim_new_gateway_derives_host_label_and_refusal_saves_nothing() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/setup/claim" => Reply::json("200 OK", r#"{"name":"Owner"}"#)
            .with_header("Set-Cookie", "acornd_session=new-cookie; Path=/; HttpOnly"),
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    let info = service
        .claim(
            &gateway.address,
            "CODE",
            "fallback@example.com",
            "Owner",
            "a long enough password",
        )
        .expect("claim new");
    assert_eq!(info.id, "127-0-0-1");
    assert_eq!(info.name, "127.0.0.1");
    assert_eq!(info.email, "fallback@example.com");
    assert!(!info.setup);
    assert_eq!(
        credentials.get_token("127-0-0-1").expect("cookie"),
        Some("new-cookie".to_string())
    );

    let sentence = "this install already has an owner: sign in instead of claiming it";
    let refused = FakeGateway::start(move |_request| Reply::text("409 Conflict", sentence));
    let refused_config = MemoryConfigStore::new();
    let refused_credentials = MemoryCredentialStore::new();
    let refused_service = GatewayService::new(refused_config.clone(), refused_credentials);
    let error = refused_service
        .claim(
            &refused.address,
            "CODE",
            "owner@example.com",
            "Owner",
            "a long enough password",
        )
        .expect_err("refused claim");
    assert_eq!(error, sentence);
    assert_eq!(
        refused_config.load().expect("config"),
        GatewayConfig::default()
    );
    assert_eq!(
        refused_service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(refused.requests().len(), 1);
}

#[test]
fn probe_session_works_without_a_connection_and_calls_no_credentials() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":true,"owner":"","email":"","signedIn":false}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials);
    let session = service
        .probe_session(&gateway.address)
        .expect("probe session");
    assert!(session.setup);
    assert!(!session.signed_in);
    assert_eq!(config.load().expect("config"), GatewayConfig::default());
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].header("authorization"), None);
    assert_eq!(requests[0].header("cookie"), None);
}

#[test]
fn remote_commands_require_connection_and_preserve_errors_with_cookie_auth() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(service.remote_status(), Err(NOT_CONNECTED.to_string()));
    assert_eq!(
        service.remote_preview("token"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.remote_apply("console.example.com", "example.com", "token"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(service.remote_enable(), Err(NOT_CONNECTED.to_string()));
    assert_eq!(service.remote_check(), Err(NOT_CONNECTED.to_string()));

    let sentence = "there is no tunnel to check yet: make it first";
    let gateway = FakeGateway::start(move |request| {
        let cookie_ok = request.header("cookie").as_deref() == Some("acornd_session=cookie-a");
        if !cookie_ok {
            return Reply::text("401 Unauthorized", AUTH_SENTENCE);
        }
        match (request.method(), request.target()) {
            ("GET", "/api/session") => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
            ),
            ("GET", "/api/workspaces") => {
                Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
            }
            ("GET", "/api/remote") => Reply::json("200 OK", r#"{"configured":true}"#),
            ("POST", "/api/remote/preview") => Reply::json("200 OK", r#"{"zones":[]}"#),
            ("POST", "/api/remote/apply") => {
                Reply::json("200 OK", r#"{"configured":true,"steps":[]}"#)
            }
            ("POST", "/api/remote/enable") => Reply::json("200 OK", r#"{"restarting":true}"#),
            ("POST", "/api/remote/check") => Reply::text("409 Conflict", sentence),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    config
        .save(&GatewayConfig {
            gateways: vec![SavedGateway {
                id: "cook".to_string(),
                label: Some("Cook".to_string()),
                address: gateway.address.clone(),
                credential: CredentialKind::Cookie,
            }],
            active_id: Some("cook".to_string()),
        })
        .expect("save config");
    credentials
        .set_token("cook", "cookie-a")
        .expect("save cookie");
    let service = GatewayService::new(config, credentials);
    service.restore().expect("restore").expect("gateway");

    assert_eq!(
        service.remote_status().expect("status"),
        serde_json::json!({"configured": true})
    );
    assert_eq!(
        service.remote_preview("cf-token").expect("preview"),
        serde_json::json!({"zones": []})
    );
    assert_eq!(
        service
            .remote_apply("console.example.com", "example.com", "cf-token")
            .expect("apply"),
        serde_json::json!({"configured": true, "steps": []})
    );
    assert_eq!(
        service.remote_enable().expect("enable"),
        serde_json::json!({"restarting": true})
    );
    assert_eq!(service.remote_check(), Err(sentence.to_string()));

    let requests = gateway.requests();
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-a")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn session_action_commands_require_a_connection() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert_eq!(
        service.rename_conversation("personal", "c1", "Title"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.hide_conversation("personal", "c1", true),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.fork_conversation("personal", "c1", "42"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.compact_conversation("personal", "c1"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.compact_preview("personal", "c1"),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.save_draft(
            "personal",
            "c1",
            "text",
            vec![serde_json::json!({"id": "a1"})]
        ),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.set_conversation_agent(
            "personal",
            "c1",
            Some("openai".to_string()),
            Some("gpt-4o".to_string()),
            Some("high".to_string()),
            Some("coder".to_string()),
        ),
        Err(NOT_CONNECTED.to_string())
    );
    assert_eq!(
        service.set_conversation_agent("personal", "c1", None, None, None, None),
        Err(NOT_CONNECTED.to_string())
    );
}

#[test]
fn session_action_commands_wrap_the_active_client() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/rename") => {
            Reply::json("200 OK", r#"{"op":"rename","ok":true}"#)
        }
        target if target.ends_with("/hide") => {
            Reply::json("200 OK", r#"{"op":"hide","hidden":true}"#)
        }
        target if target.ends_with("/fork") => Reply::json("200 OK", r#"{"forked":"new/2"}"#),
        target if target.ends_with("/compact") => Reply::json("200 OK", r#"{"compacted":true}"#),
        target if target.ends_with("/compact-preview") => {
            Reply::json("200 OK", r#"{"preview":{"tokens":1200},"entries":3}"#)
        }
        target if target.ends_with("/draft") => Reply::json(
            "200 OK",
            r#"{"text":"half","attachments":[],"updatedAt":1765800012345}"#,
        ),
        target if target.ends_with("/agent") => {
            Reply::json("200 OK", r#"{"agent":{"provider":"openai"}}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");
    let attachments = vec![
        serde_json::json!({"id": "a1", "name": "shot.png"}),
        serde_json::json!({"id": "a2", "name": "notes.txt"}),
    ];

    assert_eq!(
        service
            .rename_conversation("team room", "conv/7", "New title")
            .expect("rename"),
        serde_json::json!({"op": "rename", "ok": true})
    );
    assert_eq!(
        service
            .hide_conversation("team room", "conv/7", true)
            .expect("hide"),
        serde_json::json!({"op": "hide", "hidden": true})
    );
    assert_eq!(
        service
            .fork_conversation("team room", "conv/7", "42")
            .expect("fork"),
        serde_json::json!({"forked": "new/2"})
    );
    assert_eq!(
        service
            .compact_conversation("team room", "conv/7")
            .expect("compact"),
        serde_json::json!({"compacted": true})
    );
    assert_eq!(
        service
            .compact_preview("team room", "conv/7")
            .expect("preview"),
        serde_json::json!({"preview": {"tokens": 1200}, "entries": 3})
    );
    assert_eq!(
        service
            .save_draft("team room", "conv/7", "half", attachments)
            .expect("draft"),
        serde_json::json!({"text": "half", "attachments": [], "updatedAt": 1765800012345_u64})
    );
    assert_eq!(
        service
            .set_conversation_agent(
                "team room",
                "conv/7",
                Some("openai".to_string()),
                None,
                Some(String::new()),
                Some("coder".to_string()),
            )
            .expect("pin agent"),
        serde_json::json!({"agent": {"provider": "openai"}})
    );
    assert_eq!(
        service
            .set_conversation_agent("team room", "conv/7", None, None, None, None)
            .expect("leave agent alone"),
        serde_json::json!({"agent": {"provider": "openai"}})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 11);
    let cases: Vec<(&str, serde_json::Value)> = vec![
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/rename",
            serde_json::json!({"title": "New title"}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/hide",
            serde_json::json!({"hidden": true}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/fork",
            serde_json::json!({"at": "42"}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/compact",
            serde_json::json!({}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/compact-preview",
            serde_json::json!({}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/draft",
            serde_json::json!({
                "text": "half",
                "attachments": [
                    {"id": "a1", "name": "shot.png"},
                    {"id": "a2", "name": "notes.txt"}
                ]
            }),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/agent",
            serde_json::json!({
                "provider": "openai",
                "thinkingLevel": "",
                "definition": "coder"
            }),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/agent",
            serde_json::json!({}),
        ),
    ];
    let session_requests = &requests[..3];
    for request in session_requests[1..].iter() {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
    let action_requests = &requests[3..];
    assert_eq!(action_requests.len(), cases.len());
    for (request, (target, body)) in action_requests.iter().zip(cases) {
        assert_eq!(request.method(), "POST", "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        let parsed: serde_json::Value =
            serde_json::from_str(request.body()).expect("request body json");
        assert_eq!(parsed, body, "request {request:?}");
    }
}

#[test]
fn session_action_commands_preserve_gateway_sentences() {
    const UNAUTHORIZED: &str =
        "that is not this install's token: read it again with `acornd token`";
    const BAD_HIDE: &str = "hidden must be true or false";
    const BAD_FORK: &str = "at is required (the entry id to fork from)";
    const BUSY_COMPACT: &str = "compaction refused: a turn is running";
    const BUSY_PREVIEW: &str = "compaction preview refused: nothing to compact";
    const BAD_DRAFT: &str = "draft is too large";
    const BAD_AGENT: &str = "provider is not connected";
    let gateway = login_gateway(move |request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/rename") => Reply::text("401 Unauthorized", UNAUTHORIZED),
        target if target.ends_with("/hide") => Reply::text("400 Bad Request", BAD_HIDE),
        target if target.ends_with("/fork") => Reply::text("400 Bad Request", BAD_FORK),
        target if target.ends_with("/compact") => Reply::text("409 Conflict", BUSY_COMPACT),
        target if target.ends_with("/compact-preview") => Reply::text("409 Conflict", BUSY_PREVIEW),
        target if target.ends_with("/draft") => Reply::text("400 Bad Request", BAD_DRAFT),
        target if target.ends_with("/agent") => Reply::text("409 Conflict", BAD_AGENT),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    let results = [
        (
            service.rename_conversation("personal", "c1", "Title"),
            UNAUTHORIZED,
        ),
        (service.hide_conversation("personal", "c1", true), BAD_HIDE),
        (service.fork_conversation("personal", "c1", "42"), BAD_FORK),
        (service.compact_conversation("personal", "c1"), BUSY_COMPACT),
        (service.compact_preview("personal", "c1"), BUSY_PREVIEW),
        (
            service.save_draft("personal", "c1", "text", Vec::new()),
            BAD_DRAFT,
        ),
        (
            service.set_conversation_agent(
                "personal",
                "c1",
                Some("openai".to_string()),
                None,
                None,
                None,
            ),
            BAD_AGENT,
        ),
    ];
    for (result, sentence) in results {
        assert_eq!(result, Err(sentence.to_string()));
    }

    let requests = gateway.requests();
    assert_eq!(requests.len(), 10);
    for request in &requests[3..] {
        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn queue_attachment_and_withdraw_commands_wrap_the_active_client() {
    let gateway = login_gateway(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/messages") => {
            Reply::json("202 Accepted", r#"{"status":"accepted"}"#)
        }
        target if target.ends_with("/attachments") => Reply::json(
            "201 Created",
            r#"{"id":"att-1","name":"notes.txt","size":3,"mime":"text/plain"}"#,
        ),
        target if target.ends_with("/withdraw") => {
            Reply::json("200 OK", r#"{"status":"withdrawn"}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");
    let attachments = vec!["a1".to_string(), "a2".to_string()];

    assert_eq!(
        service
            .send_message(
                "team room",
                "conv/7",
                "steer now",
                Some("steer"),
                &attachments,
            )
            .expect("send"),
        serde_json::json!({"status": "accepted"})
    );
    assert_eq!(
        service
            .upload_attachment("team room", "notes.txt", "text/plain", b"abc")
            .expect("upload"),
        serde_json::json!({
            "id": "att-1",
            "name": "notes.txt",
            "size": 3,
            "mime": "text/plain"
        })
    );
    assert_eq!(
        service
            .withdraw_submission("team room", "conv/7", "sub/3")
            .expect("withdraw"),
        serde_json::json!({"status": "withdrawn"})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 6);
    let actions = &requests[3..];
    assert_eq!(
        actions[0].target(),
        "/api/workspaces/team%20room/conversations/conv%2F7/messages"
    );
    let sent: serde_json::Value =
        serde_json::from_str(actions[0].body()).expect("message body json");
    assert_eq!(
        sent,
        serde_json::json!({
            "text": "steer now",
            "whenBusy": "steer",
            "attachments": ["a1", "a2"]
        })
    );
    assert_eq!(
        actions[1].target(),
        "/api/workspaces/team%20room/attachments"
    );
    assert!(actions[1]
        .header("content-type")
        .is_some_and(|value| value.starts_with("multipart/form-data; boundary=")));
    let multipart = actions[1].body();
    assert!(multipart.contains("name=\"file\"; filename=\"notes.txt\""));
    assert!(multipart.contains("Content-Type: text/plain"));
    assert!(multipart.contains("abc"));
    assert_eq!(
        actions[2].target(),
        "/api/workspaces/team%20room/conversations/conv%2F7/inbox/sub%2F3/withdraw"
    );
    let withdrawn: serde_json::Value =
        serde_json::from_str(actions[2].body()).expect("withdraw body json");
    assert_eq!(withdrawn, serde_json::json!({}));
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn queue_attachment_and_withdraw_commands_preserve_gateway_sentences() {
    const BAD_WHEN_BUSY: &str = "whenBusy must be steer, followUp or reject";
    const TOO_BIG: &str = "one file carries 10 MB at most";
    const NOT_WAITING: &str = "submission is not waiting in the inbox";
    let gateway = login_gateway(move |request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        target if target.ends_with("/messages") => Reply::text("400 Bad Request", BAD_WHEN_BUSY),
        target if target.ends_with("/attachments") => {
            Reply::text("413 Request Entity Too Large", TOO_BIG)
        }
        target if target.ends_with("/withdraw") => Reply::text("409 Conflict", NOT_WAITING),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    assert_eq!(
        service.send_message("personal", "c1", "hello", Some("queue-it"), &[]),
        Err(BAD_WHEN_BUSY.to_string())
    );
    assert_eq!(
        service.upload_attachment("personal", "big.bin", "application/octet-stream", b"x"),
        Err(TOO_BIG.to_string())
    );
    assert_eq!(
        service.withdraw_submission("personal", "c1", "s1"),
        Err(NOT_WAITING.to_string())
    );
}

const HTML_PROXY_ERROR: &str = "<!DOCTYPE html><html><head><title>Error</title></head>\
<body><h1>This site can't be reached</h1><p>Cloudflare token auth sign in</p></body></html>";

#[test]
fn html_gateway_errors_mark_a_saved_gateway_offline_and_keep_others_manageable() {
    let good = token_gateway(&[("token-good", "good@example.com")]);
    let broken =
        FakeGateway::start(|_request| Reply::html("530 Origin DNS error", HTML_PROXY_ERROR));
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&good.address, "token-good", Some("Good"))
        .expect("connect good");
    let mut saved = config.load().expect("config");
    saved.gateways.push(SavedGateway {
        id: "archive".to_string(),
        label: Some("Archive".to_string()),
        address: broken.address.clone(),
        credential: CredentialKind::Cookie,
    });
    config.save(&saved).expect("save broken gateway");
    credentials
        .set_token("archive", "token-archive")
        .expect("save archive token");

    let mut snapshots = Vec::new();
    let store = service
        .switch_gateway_observed("archive", |snapshot| snapshots.push(snapshot.clone()))
        .expect("switch broken");
    assert_eq!(snapshots.len(), 2);
    assert_eq!(state_of(&store, "archive"), GatewayState::Offline);
    assert_eq!(state_of(&store, "good"), GatewayState::Saved);
    assert_eq!(store.active_id.as_deref(), Some("archive"));
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );

    let restarted = GatewayService::new(config.clone(), credentials.clone());
    let mut restore_snapshots = Vec::new();
    let error = restarted
        .restore_observed(|snapshot| restore_snapshots.push(snapshot.clone()))
        .expect_err("restore down gateway");
    assert_eq!(error, acornd_core::gateway::GATEWAY_DOWN_MESSAGE);
    assert!(!error.contains("Cloudflare"));
    assert_eq!(restore_snapshots.len(), 2);
    assert_eq!(
        state_of(&restore_snapshots[1], "archive"),
        GatewayState::Offline
    );
    assert_eq!(state_of(&restore_snapshots[1], "good"), GatewayState::Saved);

    let store = restarted.check_gateway("good").expect("check good");
    assert_eq!(state_of(&store, "good"), GatewayState::Saved);
    assert_eq!(state_of(&store, "archive"), GatewayState::Offline);
    let store = restarted.switch_gateway("good").expect("switch good");
    assert_eq!(state_of(&store, "good"), GatewayState::Connected);
    assert_eq!(state_of(&store, "archive"), GatewayState::Offline);
    assert!(restarted.load_workspace("personal").is_ok());
    assert_eq!(
        credentials.get_token("archive").expect("archive token"),
        Some("token-archive".to_string())
    );
}
