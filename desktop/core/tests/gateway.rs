mod support;

use acornd_core::gateway::{Client, GatewayError, SessionInfo, StreamItem, STREAM_LAZY_QUERY};
use support::{FakeGateway, Reply};

const TOKEN: &str = "secret-token";

#[test]
fn session_sends_the_bearer_token_and_reads_fields() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"marcelo@example.com","email":"","signedIn":true}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let session = client.session().expect("session");
    assert_eq!(
        session,
        SessionInfo {
            setup: false,
            owner: "marcelo@example.com".to_string(),
            email: String::new(),
            signed_in: true,
            verified: false,
        }
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].target(), "/api/session");
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
}

#[test]
fn sign_out_sends_delete_session_with_bearer_or_cookie_auth() {
    let gateway = FakeGateway::start(|request| {
        if request.method() == "DELETE" && request.target() == "/api/session" {
            Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":false}"#,
            )
        } else {
            Reply::text("404 Not Found", "no route")
        }
    });
    let expected = SessionInfo {
        setup: false,
        owner: "owner@example.com".to_string(),
        email: String::new(),
        signed_in: false,
        verified: false,
    };

    let token_client = Client::with_cookie(&gateway.address, TOKEN);
    assert_eq!(token_client.sign_out().expect("token sign out"), expected);
    let cookie_client = Client::with_cookie(&gateway.address, "cookie-secret");
    assert_eq!(cookie_client.sign_out().expect("cookie sign out"), expected);

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    for request in &requests {
        assert_eq!(request.method(), "DELETE");
        assert_eq!(request.target(), "/api/session");
        assert_eq!(request.body(), "");
    }
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
    assert_eq!(requests[0].header("authorization"), None);
    assert_eq!(
        requests[1].header("cookie").as_deref(),
        Some("acornd_session=cookie-secret")
    );
    assert_eq!(requests[1].header("authorization"), None);
}

#[test]
fn workspaces_and_state_use_authenticated_gets() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/workspaces" => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[{"name":"personal"}]}"#,
        ),
        "/api/workspaces/personal/state" => {
            Reply::json("200 OK", r#"{"workerUp":true,"conversations":[]}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let workspaces = client.workspaces().expect("workspaces");
    assert_eq!(workspaces["workspacesDir"], "/srv/ws");
    let state = client.workspace_state("personal").expect("state");
    assert_eq!(state["workerUp"], true);

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].target(), "/api/workspaces");
    assert_eq!(requests[1].target(), "/api/workspaces/personal/state");
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn workspaces_list_and_workspace_status_preserve_json() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/workspaces" => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[{"name":"personal","status":"running","stage":"ready","running":true}],"engines":[{"name":"bwrap"}]}"#,
        ),
        "/api/workspaces/team/status" => Reply::json(
            "200 OK",
            r#"{"status":"starting","stage":"sandbox","since":1765800012345,"error":"waiting for image"}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let workspaces = client.workspaces().expect("workspaces");
    assert_eq!(
        workspaces,
        serde_json::json!({
            "workspacesDir": "/srv/ws",
            "workspaces": [{"name": "personal", "status": "running", "stage": "ready", "running": true}],
            "engines": [{"name": "bwrap"}]
        })
    );
    let status = client.workspace_status("team").expect("status");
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
        vec!["/api/workspaces", "/api/workspaces/team/status"]
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn workspaces_list_and_status_refusal_preserve_sentence() {
    let sentence =
        "this console needs to know who is calling: no install token in the Authorization header";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let client = Client::with_cookie(&gateway.address, "wrong-token");

    for result in [client.workspaces(), client.workspace_status("team")] {
        match result {
            Err(GatewayError::Status(error)) => {
                assert_eq!(error.status, 401);
                assert_eq!(error.message, sentence);
                assert_eq!(error.to_string(), sentence);
            }
            other => panic!("expected HTTP refusal, got {other:?}"),
        }
    }
    let requests = gateway.requests();
    let targets: Vec<&str> = requests.iter().map(|request| request.target()).collect();
    assert_eq!(
        targets,
        vec!["/api/workspaces", "/api/workspaces/team/status"]
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

#[test]
fn entries_reads_one_page_with_before_and_limit() {
    let gateway = FakeGateway::start(|_request| {
        Reply::json(
            "200 OK",
            r#"{"entries":[{"id":42}],"next":"41","hasMore":true}"#,
        )
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let older = client
        .entries("personal", "7", Some("41"), 50)
        .expect("older page");
    assert_eq!(older["entries"][0]["id"], 42);
    assert_eq!(older["hasMore"], true);
    let newest = client
        .entries("personal", "7", None, 100)
        .expect("newest page");
    assert_eq!(newest["next"], "41");

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0].target(),
        "/api/workspaces/personal/conversations/7/entries?before=41&limit=50"
    );
    assert_eq!(
        requests[1].target(),
        "/api/workspaces/personal/conversations/7/entries?limit=100"
    );
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn refusal_preserves_the_gateway_status_and_sentence() {
    let sentence = "that is not this install's token: read it again with `acornd token`";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let client = Client::with_cookie(&gateway.address, "wrong-token");

    match client.workspace_state("personal") {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 401);
            assert_eq!(error.message, sentence);
            assert_eq!(error.to_string(), sentence);
        }
        other => panic!("expected HTTP refusal, got {other:?}"),
    }
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=wrong-token")
    );
}

#[test]
fn connect_without_token_refuses_before_a_request() {
    let client = Client::with_cookie("http://127.0.0.1:1", "");
    assert!(matches!(client.session(), Err(GatewayError::NoToken)));
}

#[test]
fn transport_errors_are_reported() {
    let address = "http://127.0.0.1:1".to_string();
    let client = Client::with_cookie(&address, TOKEN);

    match client.session() {
        Err(GatewayError::Transport(error)) => {
            assert!(!error.to_string().is_empty());
        }
        other => panic!("expected transport failure, got {other:?}"),
    }
    match client.session() {
        Err(error) => assert!(
            error.to_string().starts_with("gateway request failed:"),
            "error: {error}"
        ),
        other => panic!("expected transport failure, got {other:?}"),
    }
}

#[test]
fn subscribe_lazy_forwarders_state_frame_and_ping() {
    let body = "retry: 3000\n\n\
: keep-alive\n\n\
event: state\ndata: {\"workerUp\":true}\n\n\
event: frame\ndata: {\"type\":\"view\",\"conversationId\":\"7\",\"seq\":1,\"value\":{\"entries\":[]}}\n\n\
event: ping\ndata: {\"at\":123}\n\n";
    let gateway = FakeGateway::start(move |_request| Reply::sse(body));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let mut events = Vec::new();
    client
        .subscribe("personal", "7", true, |event| events.push(event))
        .expect("subscribe");

    assert_eq!(events.len(), 3);
    assert_eq!(events[0].name, "state");
    assert!(events[0].data.contains("\"workerUp\":true"));
    assert_eq!(events[1].name, "frame");
    assert!(events[1].data.contains("\"conversationId\":\"7\""));
    assert!(events[1].data.contains("\"seq\":1"));
    assert_eq!(events[2].name, "ping");
    assert!(events[2].data.contains("\"at\":123"));

    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].target(),
        format!("/api/workspaces/personal/stream?conversation=7&{STREAM_LAZY_QUERY}")
    );
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
}

#[test]
fn subscribe_without_lazy_keeps_the_legacy_stream() {
    let gateway =
        FakeGateway::start(|_request| Reply::sse("event: state\ndata: {\"workerUp\":false}\n\n"));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let mut events = Vec::new();
    client
        .subscribe("personal", "7", false, |event| events.push(event))
        .expect("subscribe");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].name, "state");

    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].target(),
        "/api/workspaces/personal/stream?conversation=7"
    );
}

#[test]
fn open_stream_delivers_items_then_closed_and_can_stop() {
    let gateway = FakeGateway::start(|_request| {
        Reply::sse("event: frame\ndata: {\"type\":\"view\"}\n\nevent: ping\ndata: {\"at\":1}\n\n")
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let handle = client
        .open_stream("personal", "7", true)
        .expect("open stream");
    let control = handle.control();
    assert!(!control.is_stopped());

    assert_eq!(
        handle.next().expect("event"),
        StreamItem::Event(acornd_core::gateway::Event {
            name: "frame".to_string(),
            data: "{\"type\":\"view\"}".to_string(),
        })
    );
    assert_eq!(
        handle.next().expect("ping"),
        StreamItem::Event(acornd_core::gateway::Event {
            name: "ping".to_string(),
            data: "{\"at\":1}".to_string(),
        })
    );
    assert_eq!(handle.next().expect("closed"), StreamItem::Closed);
    control.stop();
    assert!(handle.is_stopped());
}

#[test]
fn sse_parser_joins_multiline_data_and_skips_comments() {
    let input = ": keep-alive\n\nevent: frame\ndata: {\"a\":\ndata: 1}\n\n\ndata: plain\n\n";
    let events = acornd_core::gateway::read_sse(input.as_bytes());
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].name, "frame");
    assert_eq!(events[0].data, "{\"a\":\n1}");
    assert_eq!(events[1].name, "message");
    assert_eq!(events[1].data, "plain");
}

fn assert_status_error<T: std::fmt::Debug>(result: Result<T, GatewayError>, sentence: &str) {
    match result {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 401);
            assert_eq!(error.message, sentence);
            assert_eq!(error.to_string(), sentence);
        }
        other => panic!("expected HTTP refusal, got {other:?}"),
    }
}

#[test]
fn provider_admin_routes_send_bearer_json_and_preserve_responses() {
    let response = r#"{"ok":true,"echo":"gateway"}"#;
    let gateway = FakeGateway::start(move |_request| Reply::json("200 OK", response));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let models = vec!["gpt-4o".to_string(), "gpt-4o-mini".to_string()];
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");
    assert_eq!(
        client.provider_catalog("team room").expect("catalog"),
        expected
    );
    assert_eq!(
        client.provider_catalog("").expect("empty catalog"),
        expected
    );
    assert_eq!(client.provider_allowlist().expect("allowlist"), expected);
    assert_eq!(
        client
            .set_provider_allowlist("openai", &models)
            .expect("set allowlist"),
        expected
    );
    assert_eq!(
        client
            .set_install_default_model("openai", "gpt-4o")
            .expect("default model"),
        expected
    );
    assert_eq!(
        client
            .set_install_default_thinking("high")
            .expect("default thinking"),
        expected
    );
    assert_eq!(
        client
            .set_install_default_agent("coder")
            .expect("default agent"),
        expected
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/providers/catalog?workspace=team%20room", None),
        ("GET", "/api/providers/catalog", None),
        ("GET", "/api/providers/allowlist", None),
        (
            "PUT",
            "/api/providers/allowlist",
            Some(serde_json::json!({
                "provider": "openai",
                "models": ["gpt-4o", "gpt-4o-mini"]
            })),
        ),
        (
            "POST",
            "/api/defaults/model",
            Some(serde_json::json!({"provider": "openai", "modelId": "gpt-4o"})),
        ),
        (
            "POST",
            "/api/defaults/thinking",
            Some(serde_json::json!({"level": "high"})),
        ),
        (
            "POST",
            "/api/defaults/agent",
            Some(serde_json::json!({"definition": "coder"})),
        ),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (method, target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        match body {
            Some(body) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
                assert!(request
                    .header("content-type")
                    .is_some_and(|value| value.starts_with("application/json")));
            }
            None => assert_eq!(request.body(), ""),
        }
    }
}

#[test]
fn provider_workspace_auth_routes_encode_workspace_and_send_bodies() {
    let response = r#"{"ok":true,"echo":"gateway"}"#;
    let gateway = FakeGateway::start(move |request| {
        if request.target().ends_with("/providers/login") {
            Reply::json("202 Accepted", r#"{"status":"started","authId":"auth-7"}"#)
        } else {
            Reply::json("200 OK", response)
        }
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");

    assert_eq!(
        client
            .start_provider_login("team room", "openai", "api_key")
            .expect("start login"),
        "auth-7"
    );
    assert_eq!(
        client
            .start_provider_login("", "anthropic", "oauth")
            .expect("start default workspace login"),
        "auth-7"
    );
    assert_eq!(
        client
            .provider_logout("team room", "openai")
            .expect("logout"),
        expected
    );
    assert_eq!(
        client.refresh_providers("team room").expect("refresh"),
        expected
    );
    assert_eq!(
        client
            .answer_provider_auth("team room", "auth-7", "p1", "secret", false)
            .expect("answer"),
        expected
    );
    assert_eq!(
        client
            .answer_provider_auth("team room", "auth-7", "p2", "", true)
            .expect("cancelled answer"),
        expected
    );
    assert_eq!(
        client
            .cancel_provider_auth("team room", "auth-7")
            .expect("cancel"),
        expected
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, Option<serde_json::Value>)> = vec![
        (
            "/api/workspaces/team%20room/providers/login",
            Some(serde_json::json!({"providerId": "openai", "authType": "api_key"})),
        ),
        (
            "/api/workspaces/personal/providers/login",
            Some(serde_json::json!({"providerId": "anthropic", "authType": "oauth"})),
        ),
        (
            "/api/workspaces/team%20room/providers/logout",
            Some(serde_json::json!({"providerId": "openai"})),
        ),
        (
            "/api/workspaces/team%20room/providers/refresh",
            Some(serde_json::json!({})),
        ),
        (
            "/api/workspaces/team%20room/auth/answer",
            Some(serde_json::json!({
                "authId": "auth-7",
                "promptId": "p1",
                "value": "secret",
                "cancelled": false
            })),
        ),
        (
            "/api/workspaces/team%20room/auth/answer",
            Some(serde_json::json!({
                "authId": "auth-7",
                "promptId": "p2",
                "value": "",
                "cancelled": true
            })),
        ),
        (
            "/api/workspaces/team%20room/auth/cancel",
            Some(serde_json::json!({"authId": "auth-7"})),
        ),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), "POST", "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        let parsed: serde_json::Value =
            serde_json::from_str(request.body()).expect("request body json");
        assert_eq!(parsed, body.expect("body"), "request {request:?}");
        assert!(request
            .header("content-type")
            .is_some_and(|value| value.starts_with("application/json")));
    }
}

#[test]
fn start_provider_login_without_auth_id_fails_with_a_sentence() {
    let gateway =
        FakeGateway::start(|_request| Reply::json("202 Accepted", r#"{"status":"started"}"#));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let error = client
        .start_provider_login("personal", "openai", "oauth")
        .expect_err("missing authId");
    assert!(
        matches!(error, GatewayError::Protocol(_)),
        "error: {error:?}"
    );
    assert!(error.to_string().contains("authId"), "error: {error}");
}

#[test]
fn provider_and_default_routes_preserve_refusal_sentence() {
    let sentence = "that is not this install's token: read it again with `acornd token`";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let client = Client::with_cookie(&gateway.address, "wrong-token");

    assert_status_error(client.provider_catalog("personal"), sentence);
    assert_status_error(client.provider_allowlist(), sentence);
    assert_status_error(
        client.set_provider_allowlist("openai", &["gpt-4o".to_string()]),
        sentence,
    );
    assert_status_error(
        client.start_provider_login("personal", "openai", "oauth"),
        sentence,
    );
    assert_status_error(client.provider_logout("personal", "openai"), sentence);
    assert_status_error(client.refresh_providers("personal"), sentence);
    assert_status_error(
        client.answer_provider_auth("personal", "auth-7", "p1", "value", false),
        sentence,
    );
    assert_status_error(client.cancel_provider_auth("personal", "auth-7"), sentence);
    assert_status_error(
        client.set_install_default_model("openai", "gpt-4o"),
        sentence,
    );
    assert_status_error(client.set_install_default_thinking("high"), sentence);
    assert_status_error(client.set_install_default_agent("coder"), sentence);
    let requests = gateway.requests();
    assert_eq!(requests.len(), 11);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

#[test]
fn conversation_routes_send_expected_paths_bodies_and_preserve_json() {
    let gateway = FakeGateway::start(|request| match request.target() {
        target if target.ends_with("/conversations") => {
            Reply::json("200 OK", r#"{"conversations":[{"id":"c1"}],"active":"c1"}"#)
        }
        target if target.ends_with("/select") => Reply::json("200 OK", r#"{"active":"conv/7"}"#),
        target if target.ends_with("/messages") => {
            Reply::json("202 Accepted", r#"{"status":"accepted"}"#)
        }
        target if target.ends_with("/abort") => Reply::json("200 OK", r#"{"status":"aborted"}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let created = client
        .create_conversation("team room")
        .expect("create conversation");
    assert_eq!(created["active"], "c1");
    let default_created = client
        .create_conversation("")
        .expect("default workspace conversation");
    assert_eq!(default_created["active"], "c1");
    let selected = client
        .select_conversation("team room", "conv/7")
        .expect("select conversation");
    assert_eq!(selected["active"], "conv/7");
    let sent = client
        .send_message("team room", "conv/7", "  hi\n", None, &[])
        .expect("send message");
    assert_eq!(sent, serde_json::json!({"status": "accepted"}));
    let aborted = client
        .abort_conversation("team room", "conv/7")
        .expect("abort conversation");
    assert_eq!(aborted, serde_json::json!({"status": "aborted"}));

    let requests = gateway.requests();
    let cases: Vec<(&str, serde_json::Value)> = vec![
        (
            "/api/workspaces/team%20room/conversations",
            serde_json::json!({}),
        ),
        (
            "/api/workspaces/personal/conversations",
            serde_json::json!({}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/select",
            serde_json::json!({}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/messages",
            serde_json::json!({"text": "  hi\n", "whenBusy": "followUp", "attachments": []}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/abort",
            serde_json::json!({}),
        ),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), "POST", "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        let parsed: serde_json::Value =
            serde_json::from_str(request.body()).expect("request body json");
        assert_eq!(parsed, body, "request {request:?}");
        assert!(request
            .header("content-type")
            .is_some_and(|value| value.starts_with("application/json")));
    }
}

#[test]
fn conversation_routes_preserve_refusal_sentence() {
    let sentence = "that is not this install's token: read it again with `acornd token`";
    let gateway = FakeGateway::start(|_request| Reply::text("401 Unauthorized", sentence));
    let client = Client::with_cookie(&gateway.address, "wrong-token");

    assert_status_error(client.create_conversation("personal"), sentence);
    assert_status_error(client.select_conversation("personal", "c1"), sentence);
    assert_status_error(
        client.send_message("personal", "c1", "hello", None, &[]),
        sentence,
    );
    assert_status_error(client.abort_conversation("personal", "c1"), sentence);
    let requests = gateway.requests();
    assert_eq!(requests.len(), 4);
    for request in &requests {
        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

#[test]
fn send_message_preserves_a_400_sentence() {
    let gateway = FakeGateway::start(|_request| Reply::text("400 Bad Request", "empty message"));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    match client.send_message("personal", "c1", "   ", None, &[]) {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 400);
            assert_eq!(error.message, "empty message");
            assert_eq!(error.to_string(), "empty message");
        }
        other => panic!("expected 400 refusal, got {other:?}"),
    }
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    let body: serde_json::Value =
        serde_json::from_str(requests[0].body()).expect("request body json");
    assert_eq!(
        body,
        serde_json::json!({"text": "   ", "whenBusy": "followUp", "attachments": []})
    );
}

#[test]
fn probe_session_is_unauthenticated_and_reads_both_setup_states() {
    for (setup, body) in [
        (
            true,
            r#"{"setup":true,"owner":"","email":"","signedIn":false}"#,
        ),
        (
            false,
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":false}"#,
        ),
    ] {
        let gateway = FakeGateway::start(move |request| match request.target() {
            "/api/session" => Reply::json("200 OK", body),
            _ => Reply::text("404 Not Found", "no route"),
        });
        let session = acornd_core::gateway::probe_session(&gateway.address).expect("probe session");
        assert_eq!(session.setup, setup);
        assert_eq!(session.signed_in, false);
        if setup {
            assert_eq!(session.owner, "");
        } else {
            assert_eq!(session.owner, "owner@example.com");
        }

        let requests = gateway.requests();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].method(), "GET");
        assert_eq!(requests[0].target(), "/api/session");
        assert_eq!(requests[0].header("authorization"), None);
        assert_eq!(requests[0].header("cookie"), None);
    }
}

#[test]
fn probe_session_async_runs_off_a_tokio_runtime() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":true,"owner":"","email":"","signedIn":false}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("tokio runtime");
    let session = runtime
        .block_on(async { acornd_core::gateway::probe_session_async(&gateway.address).await })
        .expect("probe session");
    assert!(session.setup);
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].target(), "/api/session");
}

#[test]
fn probe_session_async_reports_unreachable_gateway_without_panicking() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("tokio runtime");
    let result = runtime
        .block_on(async { acornd_core::gateway::probe_session_async("http://127.0.0.1:1").await });
    match result {
        Err(GatewayError::Transport(error)) => {
            assert!(!error.to_string().is_empty());
        }
        other => panic!("expected transport error, got {other:?}"),
    }
}

#[test]
fn probe_session_reports_transport_and_status_errors() {
    let gateway =
        FakeGateway::start(|_request| Reply::text("500 Internal Server Error", "no session"));
    match acornd_core::gateway::probe_session(&gateway.address) {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 500);
            assert_eq!(error.message, "no session");
            assert_eq!(error.to_string(), "no session");
        }
        other => panic!("expected status error, got {other:?}"),
    }

    let address = "http://127.0.0.1:1".to_string();
    match acornd_core::gateway::probe_session(&address) {
        Err(GatewayError::Transport(error)) => {
            assert!(error.to_string().contains("error") || !error.to_string().is_empty());
        }
        other => panic!("expected transport error, got {other:?}"),
    }
}

#[test]
fn claim_gateway_posts_anonymous_json_captures_cookie_and_person() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/setup/claim" => Reply::json(
            "200 OK",
            r#"{"email":"owner@example.com","name":"Owner Name","role":"admin","state":"active"}"#,
        )
        .with_header(
            "Set-Cookie",
            "acornd_session=cookie-value.abc.def; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax",
        ),
        "/api/workspaces" => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });

    let claimed = acornd_core::gateway::claim_gateway(
        &gateway.address,
        "ABCD-EFGH",
        "owner@example.com",
        "Owner Name",
        "a long enough password",
    )
    .expect("claim");
    assert_eq!(claimed.cookie, "cookie-value.abc.def");
    assert_eq!(claimed.email, "owner@example.com");
    assert_eq!(claimed.name, "Owner Name");
    assert_eq!(claimed.person["role"], "admin");

    let cookie_client = Client::with_cookie(&gateway.address, &claimed.cookie);
    let workspaces = cookie_client.workspaces().expect("cookie workspaces");
    assert_eq!(workspaces["workspacesDir"], "/srv/ws");

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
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
            "label": "127.0.0.1"
        })
    );
    assert!(requests[0]
        .header("content-type")
        .is_some_and(|value| value.starts_with("application/json")));

    assert_eq!(requests[1].method(), "GET");
    assert_eq!(requests[1].target(), "/api/workspaces");
    assert_eq!(
        requests[1].header("cookie").as_deref(),
        Some("acornd_session=cookie-value.abc.def")
    );
    assert_eq!(requests[1].header("authorization"), None);
}

#[test]
fn claim_gateway_falls_back_to_the_input_email_when_person_omits_it() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/setup/claim" => Reply::json("200 OK", r#"{"name":"Owner"}"#)
            .with_header("Set-Cookie", "acornd_session=cookie-1; Path=/; HttpOnly"),
        _ => Reply::text("404 Not Found", "no route"),
    });

    let claimed = acornd_core::gateway::claim_gateway(
        &gateway.address,
        "CODE",
        "fallback@example.com",
        "Owner",
        "a long enough password",
    )
    .expect("claim");
    assert_eq!(claimed.cookie, "cookie-1");
    assert_eq!(claimed.email, "fallback@example.com");
    assert_eq!(claimed.name, "Owner");
}

#[test]
fn claim_gateway_preserves_refusal_status_and_sentence() {
    let cases = [
        (
            "401 Unauthorized",
            "that is not this install's setup code: read it again with `acornd setup-code`",
        ),
        ("400 Bad Request", "\"bad\" is not an email address"),
        (
            "409 Conflict",
            "this install already has an owner: sign in instead of claiming it",
        ),
    ];
    for (status, sentence) in cases {
        let gateway = FakeGateway::start(move |request| match request.target() {
            "/api/setup/claim" => Reply::text(status, sentence),
            _ => Reply::text("404 Not Found", "no route"),
        });
        match acornd_core::gateway::claim_gateway(
            &gateway.address,
            "CODE",
            "owner@example.com",
            "Owner",
            "a long enough password",
        ) {
            Err(GatewayError::Status(error)) => {
                let code = status
                    .split_whitespace()
                    .next()
                    .and_then(|part| part.parse::<u16>().ok())
                    .expect("status code");
                assert_eq!(error.status, code);
                assert_eq!(error.message, sentence);
                assert_eq!(error.to_string(), sentence);
            }
            other => panic!("expected refusal for {status}, got {other:?}"),
        }
        let requests = gateway.requests();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].header("authorization"), None);
        assert_eq!(requests[0].header("cookie"), None);
    }
}

#[test]
fn claim_gateway_rejects_missing_or_empty_session_cookie() {
    for header in [None, Some("acornd_session=; Path=/; HttpOnly")] {
        let gateway = FakeGateway::start(move |request| match request.target() {
            "/api/setup/claim" => {
                let reply = Reply::json("200 OK", r#"{"email":"owner@example.com"}"#);
                match header {
                    Some(value) => reply.with_header("Set-Cookie", value),
                    None => reply.with_header("Set-Cookie", "other_cookie=value; Path=/"),
                }
            }
            _ => Reply::text("404 Not Found", "no route"),
        });
        let error = acornd_core::gateway::claim_gateway(
            &gateway.address,
            "CODE",
            "owner@example.com",
            "Owner",
            "a long enough password",
        )
        .expect_err("missing cookie");
        assert!(
            matches!(error, GatewayError::Protocol(_)),
            "error: {error:?}"
        );
        assert!(
            error.to_string().contains("acornd_session"),
            "error: {error}"
        );
    }
}

#[test]
fn cookie_client_sends_cookie_header_not_authorization() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/session" => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        ),
        "/api/workspaces" => Reply::json("200 OK", r#"{"workspaces":[],"engines":[]}"#),
        "/api/workspaces/personal/state" => Reply::json("200 OK", r#"{"workerUp":true}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");

    assert_eq!(
        client.session().expect("session").owner,
        "owner@example.com"
    );
    client.workspaces().expect("workspaces");
    assert_eq!(
        client.workspace_state("personal").expect("state")["workerUp"],
        true
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 3);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }

    let empty = Client::with_cookie("http://127.0.0.1:1", "  ");
    assert!(matches!(empty.session(), Err(GatewayError::NoToken)));
}

#[test]
fn remote_routes_send_expected_methods_paths_bodies_and_auth() {
    let response = r#"{"configured":true}"#;
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");
    let gateway = FakeGateway::start(move |request| match request.target() {
        "/api/remote" if request.method() == "GET" => Reply::json("200 OK", response),
        "/api/remote/preview" if request.method() == "POST" => Reply::json("200 OK", response),
        "/api/remote/apply" if request.method() == "POST" => Reply::json("200 OK", response),
        "/api/remote/enable" if request.method() == "POST" => Reply::json("200 OK", response),
        "/api/remote/check" if request.method() == "POST" => Reply::json("200 OK", response),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(client.remote_status().expect("status"), expected);
    assert_eq!(
        client.remote_preview("cf-token").expect("preview"),
        expected
    );
    assert_eq!(
        client
            .remote_apply("console.example.com", "example.com", "cf-apply")
            .expect("apply"),
        expected
    );
    assert_eq!(client.remote_enable().expect("enable"), expected);
    assert_eq!(client.remote_check().expect("check"), expected);

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/remote", None),
        (
            "POST",
            "/api/remote/preview",
            Some(serde_json::json!({"token": "cf-token"})),
        ),
        (
            "POST",
            "/api/remote/apply",
            Some(serde_json::json!({
                "hostname": "console.example.com",
                "zone": "example.com",
                "token": "cf-apply"
            })),
        ),
        ("POST", "/api/remote/enable", Some(serde_json::json!({}))),
        ("POST", "/api/remote/check", Some(serde_json::json!({}))),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (method, target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        match body {
            Some(body) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
                assert!(request
                    .header("content-type")
                    .is_some_and(|value| value.starts_with("application/json")));
            }
            None => assert_eq!(request.body(), ""),
        }
    }
}

#[test]
fn remote_routes_use_cookie_auth_and_preserve_refusal_sentences() {
    let gateway = FakeGateway::start(|request| {
        if request.header("cookie").as_deref() == Some("acornd_session=cookie-secret") {
            Reply::json("200 OK", r#"{"restarting":false}"#)
        } else {
            Reply::text("401 Unauthorized", "remote refused: sign in again")
        }
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");
    assert_eq!(
        client.remote_enable().expect("enable"),
        serde_json::json!({"restarting": false})
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=cookie-secret")
    );
    assert_eq!(requests[0].header("authorization"), None);

    let sentence = "there is no tunnel to check yet: make it first";
    let refusal = FakeGateway::start(move |_request| Reply::text("409 Conflict", sentence));
    let wrong = Client::with_cookie(&refusal.address, "wrong-token");
    let results = [
        wrong.remote_status(),
        wrong.remote_preview("token"),
        wrong.remote_apply("console.example.com", "example.com", "token"),
        wrong.remote_enable(),
        wrong.remote_check(),
    ];
    for result in results {
        match result {
            Err(GatewayError::Status(error)) => {
                assert_eq!(error.status, 409);
                assert_eq!(error.message, sentence);
                assert_eq!(error.to_string(), sentence);
            }
            other => panic!("expected refusal, got {other:?}"),
        }
    }
    assert_eq!(refusal.requests().len(), 5);
    for request in refusal.requests() {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

fn assert_http_error<T: std::fmt::Debug>(
    result: Result<T, GatewayError>,
    status: u16,
    sentence: &str,
) {
    match result {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, status);
            assert_eq!(error.message, sentence);
            assert_eq!(error.to_string(), sentence);
        }
        other => panic!("expected HTTP {status} refusal, got {other:?}"),
    }
}

#[test]
fn session_action_routes_send_expected_paths_bodies_and_preserve_json() {
    let response = r#"{"active":"new","conversations":[{"id":"conv/7","hidden":false}],"draft":{"text":"half","attachments":[{"id":"a1"}],"updatedAt":1765800012345},"meta":{"count":2,"empty":null}}"#;
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");
    let gateway = FakeGateway::start(move |_request| Reply::json("200 OK", response));
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let attachments = vec![
        serde_json::json!({"id": "a1", "name": "shot.png", "size": 3, "mime": "image/png"}),
        serde_json::json!({"id": "a2", "name": "notes.txt", "size": 12, "mime": "text/plain"}),
    ];

    assert_eq!(
        client
            .rename_conversation("team room", "conv/7", "  New title / ü  ")
            .expect("rename"),
        expected
    );
    assert_eq!(
        client
            .hide_conversation("team room", "conv/7", true)
            .expect("hide"),
        expected
    );
    assert_eq!(
        client
            .hide_conversation("team room", "conv/7", false)
            .expect("show"),
        expected
    );
    assert_eq!(
        client
            .fork_conversation("team room", "conv/7", "42")
            .expect("fork"),
        expected
    );
    assert_eq!(
        client
            .compact_conversation("team room", "conv/7")
            .expect("compact"),
        expected
    );
    assert_eq!(
        client
            .compact_preview("team room", "conv/7")
            .expect("preview"),
        expected
    );
    assert_eq!(
        client
            .save_draft("team room", "conv/7", "half a thought", &attachments)
            .expect("draft"),
        expected
    );
    assert_eq!(
        client
            .save_draft("team room", "conv/7", "", &[])
            .expect("clear draft"),
        expected
    );
    assert_eq!(
        client
            .set_conversation_agent(
                "team room",
                "conv/7",
                Some("openai"),
                Some("gpt-4o"),
                Some("high"),
                Some("coder"),
            )
            .expect("pin agent"),
        expected
    );
    assert_eq!(
        client
            .set_conversation_agent(
                "team room",
                "conv/7",
                Some(""),
                Some(""),
                Some(""),
                Some(""),
            )
            .expect("clear pins"),
        expected
    );
    assert_eq!(
        client
            .set_conversation_agent("team room", "conv/7", None, Some("gpt-4o"), None, Some(""))
            .expect("partial pins"),
        expected
    );
    assert_eq!(
        client
            .compact_preview("", "conv/7")
            .expect("default workspace preview"),
        expected
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, serde_json::Value)> = vec![
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/rename",
            serde_json::json!({"title": "  New title / ü  "}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/hide",
            serde_json::json!({"hidden": true}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/hide",
            serde_json::json!({"hidden": false}),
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
                "text": "half a thought",
                "attachments": [
                    {"id": "a1", "name": "shot.png", "size": 3, "mime": "image/png"},
                    {"id": "a2", "name": "notes.txt", "size": 12, "mime": "text/plain"}
                ]
            }),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/draft",
            serde_json::json!({"text": "", "attachments": []}),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/agent",
            serde_json::json!({
                "provider": "openai",
                "modelId": "gpt-4o",
                "thinkingLevel": "high",
                "definition": "coder"
            }),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/agent",
            serde_json::json!({
                "provider": "",
                "modelId": "",
                "thinkingLevel": "",
                "definition": ""
            }),
        ),
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/agent",
            serde_json::json!({"modelId": "gpt-4o", "definition": ""}),
        ),
        (
            "/api/workspaces/personal/conversations/conv%2F7/compact-preview",
            serde_json::json!({}),
        ),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), "POST", "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        let parsed: serde_json::Value =
            serde_json::from_str(request.body()).expect("request body json");
        assert_eq!(parsed, body, "request {request:?}");
        assert!(request
            .header("content-type")
            .is_some_and(|value| value.starts_with("application/json")));
    }
}

#[test]
fn session_action_routes_use_cookie_auth() {
    let gateway = FakeGateway::start(|request| {
        if request.header("cookie").as_deref() == Some("acornd_session=cookie-secret") {
            Reply::json("200 OK", r#"{"ok":true}"#)
        } else {
            Reply::text("401 Unauthorized", "cookie refused")
        }
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");
    let ok = serde_json::json!({"ok": true});

    assert_eq!(
        client
            .rename_conversation("personal", "c1", "Title")
            .expect("rename"),
        ok
    );
    assert_eq!(
        client
            .hide_conversation("personal", "c1", true)
            .expect("hide"),
        ok
    );
    assert_eq!(
        client
            .fork_conversation("personal", "c1", "42")
            .expect("fork"),
        ok
    );
    assert_eq!(
        client
            .compact_conversation("personal", "c1")
            .expect("compact"),
        ok
    );
    assert_eq!(
        client.compact_preview("personal", "c1").expect("preview"),
        ok
    );
    assert_eq!(
        client
            .save_draft("personal", "c1", "text", &[])
            .expect("draft"),
        ok
    );
    assert_eq!(
        client
            .set_conversation_agent(
                "personal",
                "c1",
                Some("openai"),
                Some("gpt-4o"),
                Some("high"),
                Some("coder"),
            )
            .expect("pin agent"),
        ok
    );
    assert_eq!(
        client
            .set_conversation_agent("personal", "c1", None, None, None, None)
            .expect("leave agent alone"),
        ok
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 8);
    for request in &requests {
        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }
    let last_body: serde_json::Value =
        serde_json::from_str(requests.last().expect("last request").body())
            .expect("last body json");
    assert_eq!(last_body, serde_json::json!({}));
}

#[test]
fn session_action_routes_preserve_401_400_and_409_sentences() {
    const UNAUTHORIZED: &str =
        "that is not this install's token: read it again with `acornd token`";
    const BAD_HIDE: &str = "hidden must be true or false";
    const BAD_FORK: &str = "at is required (the entry id to fork from)";
    const BUSY_COMPACT: &str = "compaction refused: a turn is running";
    const BUSY_PREVIEW: &str = "compaction preview refused: nothing to compact";
    const BAD_DRAFT: &str = "draft is too large";
    const BAD_AGENT: &str = "provider is not connected";
    let gateway = FakeGateway::start(move |request| {
        let target = request.target();
        if target.ends_with("/rename") {
            Reply::text("401 Unauthorized", UNAUTHORIZED)
        } else if target.ends_with("/hide") {
            Reply::text("400 Bad Request", BAD_HIDE)
        } else if target.ends_with("/fork") {
            Reply::text("400 Bad Request", BAD_FORK)
        } else if target.ends_with("/compact") {
            Reply::text("409 Conflict", BUSY_COMPACT)
        } else if target.ends_with("/compact-preview") {
            Reply::text("409 Conflict", BUSY_PREVIEW)
        } else if target.ends_with("/draft") {
            Reply::text("400 Bad Request", BAD_DRAFT)
        } else if target.ends_with("/agent") {
            Reply::text("409 Conflict", BAD_AGENT)
        } else {
            Reply::text("404 Not Found", "no route")
        }
    });
    let client = Client::with_cookie(&gateway.address, "wrong-token");

    assert_http_error(
        client.rename_conversation("personal", "c1", "Title"),
        401,
        UNAUTHORIZED,
    );
    assert_http_error(
        client.hide_conversation("personal", "c1", true),
        400,
        BAD_HIDE,
    );
    assert_http_error(
        client.fork_conversation("personal", "c1", "42"),
        400,
        BAD_FORK,
    );
    assert_http_error(
        client.compact_conversation("personal", "c1"),
        409,
        BUSY_COMPACT,
    );
    assert_http_error(client.compact_preview("personal", "c1"), 409, BUSY_PREVIEW);
    assert_http_error(
        client.save_draft("personal", "c1", "text", &[]),
        400,
        BAD_DRAFT,
    );
    assert_http_error(
        client.set_conversation_agent("personal", "c1", Some("openai"), Some("gpt-4o"), None, None),
        409,
        BAD_AGENT,
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 7);
    for request in &requests {
        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}

#[test]
fn send_message_sends_when_busy_and_attachment_ids() {
    let gateway = FakeGateway::start(|request| match request.target() {
        target if target.ends_with("/messages") => {
            Reply::json("202 Accepted", r#"{"status":"accepted"}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let attachments = vec!["a1".to_string(), "a/2".to_string()];
    let accepted = serde_json::json!({"status": "accepted"});

    assert_eq!(
        client
            .send_message(
                "team room",
                "conv/7",
                "steer now",
                Some("steer"),
                &attachments
            )
            .expect("steer"),
        accepted
    );
    assert_eq!(
        client
            .send_message("personal", "c1", "empty policy", Some(""), &[])
            .expect("empty policy"),
        accepted
    );

    let requests = gateway.requests();
    let cases = [
        (
            "/api/workspaces/team%20room/conversations/conv%2F7/messages",
            serde_json::json!({
                "text": "steer now",
                "whenBusy": "steer",
                "attachments": ["a1", "a/2"]
            }),
        ),
        (
            "/api/workspaces/personal/conversations/c1/messages",
            serde_json::json!({
                "text": "empty policy",
                "whenBusy": "",
                "attachments": []
            }),
        ),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (target, body)) in requests.iter().zip(cases) {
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
fn upload_attachment_posts_multipart_with_name_mime_bytes_and_auth() {
    let response = r#"{"id":"att-1","name":"shot.png","size":11,"mime":"image/png"}"#;
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");
    let gateway = FakeGateway::start(move |request| match request.target() {
        "/api/workspaces/team%20room/attachments" => Reply::json("201 Created", response),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let uploaded = client
        .upload_attachment("team room", "shot.png", "image/png", b"hello bytes")
        .expect("upload");
    assert_eq!(uploaded, expected);

    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request.method(), "POST");
    assert_eq!(request.target(), "/api/workspaces/team%20room/attachments");
    assert_eq!(
        request.header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
    let content_type = request.header("content-type").expect("content type");
    let boundary = content_type
        .strip_prefix("multipart/form-data; boundary=")
        .expect("multipart content type");
    assert!(!boundary.is_empty());
    let body = request.body();
    assert!(body.contains(&format!("--{boundary}\r\n")));
    assert!(
        body.contains("Content-Disposition: form-data; name=\"file\"; filename=\"shot.png\"\r\n")
    );
    assert!(body.contains("Content-Type: image/png\r\n"));
    assert!(body.contains("\r\n\r\nhello bytes\r\n"));
    assert!(body.contains(&format!("--{boundary}--\r\n")));
}

#[test]
fn upload_attachment_defaults_to_octet_stream_when_mime_is_empty() {
    let gateway = FakeGateway::start(|_request| Reply::json("201 Created", r#"{"id":"a1"}"#));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client
            .upload_attachment("personal", "blob.bin", "", b"x")
            .expect("upload"),
        serde_json::json!({"id": "a1"})
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].target(), "/api/workspaces/personal/attachments");
    let body = requests[0].body();
    assert!(body.contains("filename=\"blob.bin\""));
    assert!(body.contains("Content-Type: application/octet-stream\r\n"));
}

#[test]
fn upload_attachment_uses_cookie_auth_and_preserves_400_and_413_sentences() {
    const EMPTY: &str = "empty files carry nothing";
    const TOO_BIG: &str = "one file carries 10 MB at most";
    let gateway = FakeGateway::start(move |request| {
        let body = request.body();
        if body.contains("empty.txt") {
            Reply::text("400 Bad Request", EMPTY)
        } else if body.contains("big.bin") {
            Reply::text("413 Request Entity Too Large", TOO_BIG)
        } else {
            Reply::text("404 Not Found", "no route")
        }
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");

    assert_http_error(
        client.upload_attachment("personal", "empty.txt", "text/plain", &[]),
        400,
        EMPTY,
    );
    assert_http_error(
        client.upload_attachment(
            "personal",
            "big.bin",
            "application/octet-stream",
            &[b'x'; 8],
        ),
        413,
        TOO_BIG,
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    for request in &requests {
        assert_eq!(request.method(), "POST");
        assert_eq!(request.target(), "/api/workspaces/personal/attachments");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn withdraw_submission_posts_encoded_path_and_empty_json_and_preserves_response() {
    let response = r#"{"status":"withdrawn"}"#;
    let expected: serde_json::Value = serde_json::from_str(response).expect("response json");
    let gateway = FakeGateway::start(move |request| match request.target() {
        "/api/workspaces/team%20room/conversations/conv%2F7/inbox/sub%2F3/withdraw" => {
            Reply::json("200 OK", response)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client
            .withdraw_submission("team room", "conv/7", "sub/3")
            .expect("withdraw"),
        expected
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request.method(), "POST");
    assert_eq!(
        request.target(),
        "/api/workspaces/team%20room/conversations/conv%2F7/inbox/sub%2F3/withdraw"
    );
    assert_eq!(
        request.header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
    assert!(request
        .header("content-type")
        .is_some_and(|value| value.starts_with("application/json")));
    let body: serde_json::Value = serde_json::from_str(request.body()).expect("request body json");
    assert_eq!(body, serde_json::json!({}));
}

#[test]
fn withdraw_submission_uses_cookie_auth_and_preserves_error_sentence() {
    const NOT_WAITING: &str = "submission is not waiting in the inbox";
    let gateway = FakeGateway::start(move |request| match request.target() {
        "/api/workspaces/personal/conversations/c1/inbox/s1/withdraw" => {
            Reply::text("409 Conflict", NOT_WAITING)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");

    assert_http_error(
        client.withdraw_submission("personal", "c1", "s1"),
        409,
        NOT_WAITING,
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method(), "POST");
    assert_eq!(
        requests[0].header("cookie").as_deref(),
        Some("acornd_session=cookie-secret")
    );
    assert_eq!(requests[0].header("authorization"), None);
    let body: serde_json::Value =
        serde_json::from_str(requests[0].body()).expect("request body json");
    assert_eq!(body, serde_json::json!({}));
}

const HTML_PROXY_ERROR: &str = "<!DOCTYPE html><html><head><title>Error</title></head>\
<body><h1>This site can't be reached</h1><p>Cloudflare token auth sign in</p></body></html>";

#[test]
fn html_proxy_errors_become_gateway_down_without_the_markup() {
    let gateway = FakeGateway::start(|_request| Reply::html("502 Bad Gateway", HTML_PROXY_ERROR));
    let client = Client::with_cookie(&gateway.address, TOKEN);

    for result in [
        client.session().map(|_| ()),
        client.workspaces().map(|_| ()),
    ] {
        match result {
            Err(GatewayError::Status(error)) => {
                assert_eq!(error.status, 502);
                assert_eq!(error.code(), Some(acornd_core::gateway::GATEWAY_DOWN_CODE));
                assert_eq!(error.message, acornd_core::gateway::GATEWAY_DOWN_MESSAGE);
                assert_eq!(
                    error.to_string(),
                    acornd_core::gateway::GATEWAY_DOWN_MESSAGE
                );
                assert!(!error.to_string().contains("Cloudflare"));
            }
            other => panic!("expected gateway down, got {other:?}"),
        }
    }
    match client.open_stream("personal", "7", true) {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.message, acornd_core::gateway::GATEWAY_DOWN_MESSAGE);
            assert_eq!(error.code(), Some(acornd_core::gateway::GATEWAY_DOWN_CODE));
        }
        Err(other) => panic!("expected gateway down, got {other:?}"),
        Ok(_) => panic!("expected gateway down, got an open stream"),
    }
}

#[test]
fn html_success_bodies_and_empty_server_errors_are_gateway_down() {
    let html_ok = FakeGateway::start(|_request| Reply::html("200 OK", HTML_PROXY_ERROR));
    let client = Client::with_cookie(&html_ok.address, TOKEN);
    match client.session() {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.message, acornd_core::gateway::GATEWAY_DOWN_MESSAGE);
            assert_eq!(error.code(), Some(acornd_core::gateway::GATEWAY_DOWN_CODE));
        }
        other => panic!("expected gateway down, got {other:?}"),
    }

    let empty_server_error =
        FakeGateway::start(|_request| Reply::text("500 Internal Server Error", ""));
    let client = Client::with_cookie(&empty_server_error.address, TOKEN);
    match client.workspaces() {
        Err(GatewayError::Status(error)) => {
            assert_eq!(error.status, 500);
            assert_eq!(error.message, acornd_core::gateway::GATEWAY_DOWN_MESSAGE);
        }
        other => panic!("expected gateway down, got {other:?}"),
    }
}
