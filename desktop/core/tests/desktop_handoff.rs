mod support;

use std::sync::{Arc, Mutex};

use acornd_core::config::{ConfigStore, CredentialKind, MemoryConfigStore};
use acornd_core::credentials::{CredentialStore, MemoryCredentialStore};
use acornd_core::gateway::{self, HandoffCreated, HandoffPoll};
use acornd_core::shell::{GatewayService, GatewayState, HandoffPollResult};
use serde_json::{json, Value};
use support::{FakeGateway, Reply};

fn request_json(request: &support::Request) -> Value {
    serde_json::from_str(request.body()).expect("json request body")
}

fn login_reply(cookie: &str, email: &str) -> Reply {
    Reply::json(
        "200 OK",
        &format!(r#"{{"setup":false,"email":"{email}","signedIn":true,"verified":true}}"#),
    )
    .with_header(
        "Set-Cookie",
        &format!("acornd_session={cookie}; Path=/; Max-Age=15552000; HttpOnly; SameSite=Lax"),
    )
}

#[test]
fn handoff_helpers_hash_verify_build_url_and_parse_answers() {
    let one = gateway::new_handoff_verifier().expect("verifier one");
    let two = gateway::new_handoff_verifier().expect("verifier two");
    assert_eq!(one.len(), 43);
    assert_eq!(two.len(), 43);
    assert_ne!(one, two);
    assert_eq!(gateway::handoff_hash(&one), gateway::handoff_hash(&one));
    assert_ne!(gateway::handoff_hash(&one), gateway::handoff_hash(&two));
    assert_eq!(
        gateway::handoff_hash("abc"),
        "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0"
    );
    assert!(!one.contains('='));
    assert!(!one.contains('+'));
    assert!(!one.contains('/'));

    let created = HandoffCreated {
        request_id: "request-one".to_string(),
        path: "/desktop/connect#request-one".to_string(),
        expires_at: "2026-12-23T12:05:00Z".to_string(),
    };
    assert_eq!(
        gateway::handoff_url(" https://lab.example.ts.net/ ", &created).expect("url"),
        "https://lab.example.ts.net/desktop/connect#request-one"
    );
    for bad in [
        HandoffCreated {
            request_id: "request-one".to_string(),
            path: "https://evil.example/desktop/connect#request-one".to_string(),
            expires_at: String::new(),
        },
        HandoffCreated {
            request_id: "request-one".to_string(),
            path: "/desktop/connect#other".to_string(),
            expires_at: String::new(),
        },
        HandoffCreated {
            request_id: String::new(),
            path: "/desktop/connect#".to_string(),
            expires_at: String::new(),
        },
    ] {
        assert!(matches!(
            gateway::handoff_url("https://lab.example.ts.net", &bad),
            Err(gateway::GatewayError::Protocol(_))
        ));
    }
    assert!(matches!(
        gateway::handoff_url("   ", &created),
        Err(gateway::GatewayError::Protocol(_))
    ));

    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/desktop/handoff") => {
            let body = request_json(request);
            assert_eq!(body["label"], "Studio Mac");
            assert_eq!(body["verifier_hash"].as_str().map(str::len), Some(43));
            assert!(body.get("verifier").is_none());
            Reply::json(
                "200 OK",
                r#"{"request_id":"req-1","path":"/desktop/connect#req-1","expires_at":"2026-12-23T12:05:00Z"}"#,
            )
        }
        ("POST", "/api/desktop/handoff/poll") => {
            let body = request_json(request);
            if body["verifier"] == "verifier-one" {
                Reply::json(
                    "200 OK",
                    r#"{"status":"pending","expires_at":"2026-12-23T12:05:00Z"}"#,
                )
            } else if body["verifier"] == "verifier-two" {
                Reply::json(
                    "200 OK",
                    r#"{"status":"approved","code":"one-time-code","expires_at":"2026-12-23T12:05:00Z"}"#,
                )
            } else if body["verifier"] == "verifier-three" {
                Reply::json("200 OK", r#"{"status":"cancelled"}"#)
            } else if body["verifier"] == "verifier-bad" {
                Reply::json("200 OK", r#"{"status":"approved"}"#)
            } else if body["verifier"] == "verifier-weird" {
                Reply::json("200 OK", r#"{"status":"mystery"}"#)
            } else {
                Reply::text(
                    "410 Gone",
                    "this desktop sign-in expired or was cancelled: start again from the desktop app",
                )
            }
        }
        ("POST", "/api/desktop/handoff/redeem") => {
            let body = request_json(request);
            assert_eq!(
                body,
                json!({"request_id":"req-1","code":"one-time-code","verifier":"verifier-two"})
            );
            login_reply("redeemed-cookie", "ada@example.com")
        }
        ("POST", "/api/desktop/handoff/cancel") => {
            let body = request_json(request);
            assert_eq!(
                body,
                json!({"request_id":"req-1","verifier":"verifier-two"})
            );
            Reply::json("200 OK", r#"{"cancelled":true}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });

    let begin = gateway::begin_handoff(
        &gateway.address,
        &gateway::handoff_hash("verifier"),
        "Studio Mac",
    )
    .expect("begin handoff");
    assert_eq!(begin.request_id, "req-1");
    assert_eq!(begin.path, "/desktop/connect#req-1");
    assert_eq!(
        gateway::handoff_url(&gateway.address, &begin).expect("url"),
        format!("{}/desktop/connect#req-1", gateway.address)
    );

    assert_eq!(
        gateway::poll_handoff(&gateway.address, "req-1", "verifier-one").expect("pending"),
        HandoffPoll::Pending {
            expires_at: "2026-12-23T12:05:00Z".to_string()
        }
    );
    assert_eq!(
        gateway::poll_handoff(&gateway.address, "req-1", "verifier-two").expect("approved"),
        HandoffPoll::Approved {
            code: "one-time-code".to_string(),
            expires_at: "2026-12-23T12:05:00Z".to_string()
        }
    );
    assert_eq!(
        gateway::poll_handoff(&gateway.address, "req-1", "verifier-three").expect("cancelled"),
        HandoffPoll::Cancelled
    );
    for verifier in ["verifier-bad", "verifier-weird"] {
        assert!(matches!(
            gateway::poll_handoff(&gateway.address, "req-1", verifier),
            Err(gateway::GatewayError::Protocol(_))
        ));
    }
    match gateway::poll_handoff(&gateway.address, "req-1", "verifier-gone") {
        Err(gateway::GatewayError::Status(error)) => {
            assert_eq!(error.status, 410);
            assert!(error.message.contains("start again"));
        }
        other => panic!("expected 410 refusal, got {other:?}"),
    }

    let login = gateway::redeem_handoff(&gateway.address, "req-1", "one-time-code", "verifier-two")
        .expect("redeem");
    assert_eq!(login.cookie, "redeemed-cookie");
    assert_eq!(login.session.email, "ada@example.com");
    assert!(login.session.signed_in && login.session.verified);
    gateway::cancel_handoff(&gateway.address, "req-1", "verifier-two").expect("cancel handoff");

    let requests = gateway.requests();
    assert_eq!(requests.len(), 9);
    for request in &requests {
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("cookie"), None);
        assert_eq!(request.method(), "POST");
    }
    assert_eq!(
        requests
            .iter()
            .map(|request| request.target())
            .collect::<Vec<_>>(),
        vec![
            "/api/desktop/handoff",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/poll",
            "/api/desktop/handoff/redeem",
            "/api/desktop/handoff/cancel",
        ]
    );
}

#[test]
fn shell_handoff_polls_redeems_saves_cookie_not_code_or_verifier() {
    let polls = Arc::new(Mutex::new(0usize));
    let poll_count = polls.clone();
    let gateway = FakeGateway::start(move |request| match (request.method(), request.target()) {
        ("POST", "/api/desktop/handoff") => {
            let body = request_json(request);
            assert_eq!(body["label"], "Lab");
            assert_eq!(body["verifier_hash"].as_str().map(str::len), Some(43));
            Reply::json(
                "200 OK",
                r#"{"request_id":"req-shell","path":"/desktop/connect#req-shell","expires_at":"2026-12-23T12:05:00Z"}"#,
            )
        }
        ("POST", "/api/desktop/handoff/poll") => {
            let mut count = poll_count.lock().expect("polls lock");
            *count += 1;
            if *count == 1 {
                Reply::json(
                    "200 OK",
                    r#"{"status":"pending","expires_at":"2026-12-23T12:05:00Z"}"#,
                )
            } else {
                Reply::json(
                    "200 OK",
                    r#"{"status":"approved","code":"redeem-code","expires_at":"2026-12-23T12:05:00Z"}"#,
                )
            }
        }
        ("POST", "/api/desktop/handoff/redeem") => {
            let body = request_json(request);
            assert_eq!(body["code"], "redeem-code");
            assert_eq!(body["request_id"], "req-shell");
            assert!(body["verifier"]
                .as_str()
                .is_some_and(|value| value.len() == 43));
            login_reply("handoff-cookie", "ada@example.com")
        }
        ("GET", "/api/session")
            if request.header("cookie").as_deref() == Some("acornd_session=handoff-cookie") =>
        {
            Reply::json(
                "200 OK",
                r#"{"setup":false,"email":"ada@example.com","signedIn":true,"verified":true}"#,
            )
        }
        ("GET", "/api/workspaces")
            if request.header("cookie").as_deref() == Some("acornd_session=handoff-cookie") =>
        {
            Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#)
        }
        ("GET", "/api/workspaces/personal/state")
            if request.header("cookie").as_deref() == Some("acornd_session=handoff-cookie") =>
        {
            Reply::json("200 OK", r#"{"workerUp":true}"#)
        }
        _ => Reply::text("401 Unauthorized", "no session"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    let start = service
        .begin_passkey_handoff(gateway.address_without_scheme(), Some("  Lab  "))
        .expect("begin");
    assert_eq!(start.id, "req-shell");
    assert_eq!(
        start.url,
        format!("{}/desktop/connect#req-shell", gateway.address)
    );
    assert_eq!(start.expires_at, "2026-12-23T12:05:00Z");

    let pending = service
        .poll_passkey_handoff(&start.id)
        .expect("pending poll");
    assert_eq!(
        pending,
        HandoffPollResult::Pending {
            expires_at: "2026-12-23T12:05:00Z".to_string()
        }
    );
    assert!(config.load().expect("config").gateways.is_empty());

    let connected = service
        .poll_passkey_handoff(&start.id)
        .expect("connected poll");
    let info = match connected {
        HandoffPollResult::Connected { gateway } => gateway,
        other => panic!("expected connected, got {other:?}"),
    };
    assert_eq!(info.id, "lab");
    assert_eq!(info.name, "Lab");
    assert_eq!(info.email, "ada@example.com");
    assert_eq!(
        credentials.get_token("lab").expect("stored cookie"),
        Some("handoff-cookie".to_string())
    );
    let saved = config.load().expect("saved config");
    assert_eq!(saved.gateways.len(), 1);
    assert_eq!(saved.gateways[0].credential, CredentialKind::Cookie);
    assert_eq!(saved.active_id.as_deref(), Some("lab"));
    assert_eq!(
        service.gateways_state().expect("state").gateways[0].state,
        GatewayState::Connected
    );
    assert!(service.load_workspace("personal").is_ok());
    assert!(service.poll_passkey_handoff(&start.id).is_err());

    let info_json = serde_json::to_string(&info).expect("info json");
    let stored = credentials
        .get_token("lab")
        .expect("cookie")
        .unwrap_or_default();
    assert!(!info_json.contains("redeem-code"));
    assert!(!info_json.contains("verifier"));
    assert_eq!(stored, "handoff-cookie");

    let requests = gateway.requests();
    let create = requests
        .iter()
        .find(|request| request.target() == "/api/desktop/handoff")
        .expect("create request");
    let create_body = request_json(create);
    let verifier_hash = create_body["verifier_hash"].as_str().expect("hash");
    let poll = requests
        .iter()
        .find(|request| request.target() == "/api/desktop/handoff/poll")
        .expect("poll request");
    let verifier = request_json(poll)["verifier"]
        .as_str()
        .expect("verifier")
        .to_string();
    assert_eq!(gateway::handoff_hash(&verifier), verifier_hash);
    let redeem = requests
        .iter()
        .find(|request| request.target() == "/api/desktop/handoff/redeem")
        .expect("redeem request");
    assert_eq!(request_json(redeem)["verifier"], verifier);
    for request in requests
        .iter()
        .filter(|request| request.target().starts_with("/api/desktop/handoff"))
    {
        assert_eq!(request.header("cookie"), None);
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn shell_handoff_cancel_denial_expiry_and_refusal_save_nothing() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/desktop/handoff") => Reply::json(
            "200 OK",
            r#"{"request_id":"req-one","path":"/desktop/connect#req-one","expires_at":"2026-12-23T12:05:00Z"}"#,
        ),
        ("POST", "/api/desktop/handoff/poll") => {
            let body = request_json(request);
            if body["request_id"] == "req-cancel" {
                Reply::json("200 OK", r#"{"status":"cancelled"}"#)
            } else if body["request_id"] == "req-expired" {
                Reply::text(
                    "410 Gone",
                    "this desktop sign-in expired or was cancelled: start again from the desktop app",
                )
            } else {
                Reply::json(
                    "200 OK",
                    r#"{"status":"approved","code":"code-one","expires_at":"2026-12-23T12:05:00Z"}"#,
                )
            }
        }
        ("POST", "/api/desktop/handoff/redeem") => Reply::text(
            "410 Gone",
            "this desktop sign-in expired or was cancelled: start again from the desktop app",
        ),
        ("POST", "/api/desktop/handoff/cancel") => {
            let body = request_json(request);
            assert!(body["verifier"]
                .as_str()
                .is_some_and(|value| value.len() == 43));
            Reply::json("200 OK", r#"{"cancelled":true}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());

    // Desktop cancel removes the pending request and stops polling.
    let start = service
        .begin_passkey_handoff(&gateway.address, Some("Lab"))
        .expect("begin");
    service
        .cancel_passkey_handoff(&start.id)
        .expect("cancel handoff");
    assert!(service.poll_passkey_handoff(&start.id).is_err());
    service
        .cancel_passkey_handoff("missing")
        .expect("cancel missing is idempotent");

    // A browser denial returns a clear cancelled status and saves nothing.
    let cancel_gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/desktop/handoff") => Reply::json(
            "200 OK",
            r#"{"request_id":"req-cancel","path":"/desktop/connect#req-cancel","expires_at":"2026-12-23T12:05:00Z"}"#,
        ),
        ("POST", "/api/desktop/handoff/poll") => Reply::json("200 OK", r#"{"status":"cancelled"}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let cancelled = service
        .begin_passkey_handoff(&cancel_gateway.address, Some("Lab"))
        .expect("begin cancel");
    assert_eq!(
        service
            .poll_passkey_handoff(&cancelled.id)
            .expect("cancelled poll"),
        HandoffPollResult::Cancelled
    );
    assert!(service.poll_passkey_handoff(&cancelled.id).is_err());

    // Expiry and redeem refusal keep the gateway sentence and leave no session.
    let expired = service
        .begin_passkey_handoff(&gateway.address, Some("Lab"))
        .expect("begin expired");
    let error = service
        .poll_passkey_handoff(&expired.id)
        .expect_err("expired poll");
    assert!(error.contains("start again"), "error: {error}");
    assert!(service.poll_passkey_handoff(&expired.id).is_err());

    let refused = service
        .begin_passkey_handoff(&gateway.address, Some("Lab"))
        .expect("begin refused");
    let error = service
        .poll_passkey_handoff(&refused.id)
        .expect_err("redeem refusal");
    assert!(error.contains("expired or was cancelled"), "error: {error}");
    assert!(config.load().expect("config").gateways.is_empty());
    assert_eq!(credentials.get_token("lab").expect("token"), None);
    assert!(service.gateways_state().expect("state").gateways.is_empty());
    assert!(gateway
        .requests()
        .iter()
        .any(|request| { request.target() == "/api/desktop/handoff/cancel" }));
    // A malformed create/poll/url answer is reported rather than saved.
    let missing = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    assert!(missing.begin_passkey_handoff("   ", Some("Lab")).is_err());
    assert!(missing.poll_passkey_handoff("missing").is_err());
}
