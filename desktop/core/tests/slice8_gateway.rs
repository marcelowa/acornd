mod support;

use acornd_core::gateway::{Client, GatewayError, SupportBundle};
use serde_json::json;
use support::{FakeGateway, Reply};

const TOKEN: &str = "secret-token";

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
fn workspace_admin_routes_send_methods_paths_bodies_and_auth() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/workspaces") => Reply::json("200 OK", r#"{"op":"create"}"#),
        ("POST", "/api/workspaces/team%20room/update") => {
            Reply::json("200 OK", r#"{"op":"update"}"#)
        }
        ("POST", "/api/workspaces/team%20room/remove") => {
            Reply::json("200 OK", r#"{"op":"remove"}"#)
        }
        ("POST", "/api/workspaces/team%20room/members") => {
            Reply::json("200 OK", r#"{"op":"add-member"}"#)
        }
        ("DELETE", "/api/workspaces/team%20room/members/ana%2Bops%40example.com") => {
            Reply::json("200 OK", r#"{"op":"remove-member"}"#)
        }
        ("GET", "/api/workspaces/team%20room/support/preview") => {
            Reply::json("200 OK", r#"{"workspace":"team room"}"#)
        }
        ("GET", "/api/runs") => Reply::json("200 OK", r#"{"runs":[{"id":"r1"}]}"#),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    let create_body = json!({"name": "room", "engine": "bwrap", "extra": true});
    let patch = json!({
        "title": "Renamed",
        "keep_alive": true,
        "network": "off",
        "disable_devices": true
    });
    assert_eq!(
        client
            .create_workspace(create_body.clone())
            .expect("create workspace"),
        json!({"op": "create"})
    );
    assert_eq!(
        client
            .update_workspace("team room", patch.clone())
            .expect("update workspace"),
        json!({"op": "update"})
    );
    assert_eq!(
        client
            .remove_workspace("team room")
            .expect("remove workspace"),
        json!({"op": "remove"})
    );
    assert_eq!(
        client
            .add_workspace_member("team room", "ana+ops@example.com")
            .expect("add member"),
        json!({"op": "add-member"})
    );
    assert_eq!(
        client
            .remove_workspace_member("team room", "ana+ops@example.com")
            .expect("remove member"),
        json!({"op": "remove-member"})
    );
    assert_eq!(
        client
            .workspace_support_preview("team room")
            .expect("support preview"),
        json!({"workspace": "team room"})
    );
    assert_eq!(
        client.list_runs().expect("list runs"),
        json!({"runs": [{"id": "r1"}]})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("POST", "/api/workspaces", Some(create_body)),
        ("POST", "/api/workspaces/team%20room/update", Some(patch)),
        (
            "POST",
            "/api/workspaces/team%20room/remove",
            Some(json!({})),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/members",
            Some(json!({"email": "ana+ops@example.com"})),
        ),
        (
            "DELETE",
            "/api/workspaces/team%20room/members/ana%2Bops%40example.com",
            None,
        ),
        ("GET", "/api/workspaces/team%20room/support/preview", None),
        ("GET", "/api/runs", None),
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
fn support_bundle_reads_bytes_filename_and_falls_back_to_workspace_name() {
    let gateway = FakeGateway::start(|request| match request.target() {
        "/api/workspaces/site/support/bundle" => Reply::text("200 OK", "tar-gz-bytes").with_header(
            "Content-Disposition",
            "attachment; filename=\"acornd-support-site-20261217-120000.tar.gz\"",
        ),
        "/api/workspaces/team%20room/support/bundle" => Reply::text("200 OK", "fallback-bytes"),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client
            .download_workspace_support("site")
            .expect("support bundle"),
        SupportBundle {
            filename: "acornd-support-site-20261217-120000.tar.gz".to_string(),
            bytes: b"tar-gz-bytes".to_vec(),
        }
    );
    assert_eq!(
        client
            .download_workspace_support("team room")
            .expect("fallback bundle"),
        SupportBundle {
            filename: "acornd-support-team room.tar.gz".to_string(),
            bytes: b"fallback-bytes".to_vec(),
        }
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].target(), "/api/workspaces/site/support/bundle");
    assert_eq!(
        requests[1].target(),
        "/api/workspaces/team%20room/support/bundle"
    );
    for request in &requests {
        assert_eq!(request.method(), "GET");
        assert_eq!(request.body(), "");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn workspace_defaults_and_agents_send_paths_bodies_and_auth() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/workspaces/team%20room/default-model") => {
            Reply::json("200 OK", r#"{"op":"default-model"}"#)
        }
        ("POST", "/api/workspaces/team%20room/default-thinking") => {
            Reply::json("200 OK", r#"{"op":"default-thinking"}"#)
        }
        ("POST", "/api/workspaces/team%20room/default-agent") => {
            Reply::json("200 OK", r#"{"op":"default-agent"}"#)
        }
        ("GET", "/api/workspaces/team%20room/agents") => {
            Reply::json("200 OK", r#"{"defaults":[],"skills":[],"agents":[]}"#)
        }
        ("POST", "/api/workspaces/team%20room/agents/reload") => {
            Reply::json("200 OK", r#"{"reloaded":true}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client
            .set_workspace_default_model("team room", "anthropic", "claude-sonnet")
            .expect("default model"),
        json!({"op": "default-model"})
    );
    assert_eq!(
        client
            .set_workspace_default_thinking("team room", "high")
            .expect("default thinking"),
        json!({"op": "default-thinking"})
    );
    assert_eq!(
        client
            .set_workspace_default_agent("team room", "reviewer")
            .expect("default agent"),
        json!({"op": "default-agent"})
    );
    assert_eq!(
        client.workspace_agents("team room").expect("agents"),
        json!({"defaults": [], "skills": [], "agents": []})
    );
    assert_eq!(
        client.reload_agents("team room").expect("reload agents"),
        json!({"reloaded": true})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, Option<serde_json::Value>)> = vec![
        (
            "/api/workspaces/team%20room/default-model",
            Some(json!({"provider": "anthropic", "modelId": "claude-sonnet"})),
        ),
        (
            "/api/workspaces/team%20room/default-thinking",
            Some(json!({"level": "high"})),
        ),
        (
            "/api/workspaces/team%20room/default-agent",
            Some(json!({"definition": "reviewer"})),
        ),
        ("/api/workspaces/team%20room/agents", None),
        ("/api/workspaces/team%20room/agents/reload", Some(json!({}))),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (target, body)) in requests.iter().zip(cases) {
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
        match body {
            Some(body) => {
                assert_eq!(request.method(), "POST");
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
                assert!(request
                    .header("content-type")
                    .is_some_and(|value| value.starts_with("application/json")));
            }
            None => {
                assert_eq!(request.method(), "GET");
                assert_eq!(request.body(), "");
            }
        }
    }
}

#[test]
fn secret_routes_send_scopes_encoded_names_bodies_and_auth() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/workspaces/team%20room/secrets") => Reply::json(
            "200 OK",
            r#"{"workspace":{"name":"team room"},"global":[],"own":[],"effective":[]}"#,
        ),
        ("POST", "/api/secrets") => Reply::json("200 OK", r#"{"secret":{"scope":"global"}}"#),
        ("POST", "/api/workspaces/team%20room/secrets") => {
            Reply::json("200 OK", r#"{"secret":{"scope":"workspace"}}"#)
        }
        ("POST", "/api/secrets/api%2Ftoken%40prod/rotate") => {
            Reply::json("200 OK", r#"{"secret":{"rotated":"global"}}"#)
        }
        ("POST", "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod/rotate") => {
            Reply::json("200 OK", r#"{"secret":{"rotated":"workspace"}}"#)
        }
        ("DELETE", "/api/secrets/api%2Ftoken%40prod") => {
            Reply::json("200 OK", r#"{"deleted":"api/token@prod","scope":"global"}"#)
        }
        ("DELETE", "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod") => Reply::json(
            "200 OK",
            r#"{"deleted":"api/token@prod","scope":"workspace"}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client.list_secrets("team room").expect("list secrets"),
        json!({
            "workspace": {"name": "team room"},
            "global": [],
            "own": [],
            "effective": []
        })
    );
    let global_body = json!({
        "name": "api/token@prod",
        "description": "production token",
        "value": "s3cret",
        "hosts": ["api.example.com"],
        "substitution": {"headers": true, "query": false, "body": true},
        "allowEnv": false
    });
    assert_eq!(
        client
            .put_secret("team room", "global", global_body.clone())
            .expect("put global secret"),
        json!({"secret": {"scope": "global"}})
    );
    let workspace_body = json!({
        "name": "api/token@prod",
        "description": "workspace token",
        "value": "other",
        "allowEnv": true
    });
    assert_eq!(
        client
            .put_secret("team room", "workspace", workspace_body.clone())
            .expect("put workspace secret"),
        json!({"secret": {"scope": "workspace"}})
    );
    assert_eq!(
        client
            .rotate_secret("team room", "global", "api/token@prod", "new-global")
            .expect("rotate global secret"),
        json!({"secret": {"rotated": "global"}})
    );
    assert_eq!(
        client
            .rotate_secret("team room", "workspace", "api/token@prod", "new-workspace")
            .expect("rotate workspace secret"),
        json!({"secret": {"rotated": "workspace"}})
    );
    assert_eq!(
        client
            .delete_secret("team room", "global", "api/token@prod")
            .expect("delete global secret"),
        json!({"deleted": "api/token@prod", "scope": "global"})
    );
    assert_eq!(
        client
            .delete_secret("team room", "workspace", "api/token@prod")
            .expect("delete workspace secret"),
        json!({"deleted": "api/token@prod", "scope": "workspace"})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/workspaces/team%20room/secrets", None),
        ("POST", "/api/secrets", Some(global_body)),
        (
            "POST",
            "/api/workspaces/team%20room/secrets",
            Some(workspace_body),
        ),
        (
            "POST",
            "/api/secrets/api%2Ftoken%40prod/rotate",
            Some(json!({"value": "new-global"})),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod/rotate",
            Some(json!({"value": "new-workspace"})),
        ),
        ("DELETE", "/api/secrets/api%2Ftoken%40prod", None),
        (
            "DELETE",
            "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod",
            None,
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
fn secret_scope_refuses_invalid_scope_before_a_request() {
    let gateway = FakeGateway::start(|_request| Reply::text("500 Internal Server Error", "unused"));
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let results = [
        client.put_secret("team room", "everywhere", json!({"name": "x"})),
        client.rotate_secret("team room", "everywhere", "x", "value"),
        client.delete_secret("team room", "everywhere", "x"),
    ];
    for result in results {
        match result {
            Err(GatewayError::Protocol(message)) => {
                assert_eq!(message, "scope must be global or workspace");
            }
            other => panic!("expected invalid scope error, got {other:?}"),
        }
    }
    assert!(gateway.requests().is_empty());
}

#[test]
fn command_and_secret_request_routes_send_paths_bodies_and_auth() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/workspaces/team%20room/commands") => Reply::json(
            "200 OK",
            r#"{"commands":[{"name":"review","description":"Review diff","argumentHint":"[paths]","source":"workspace"}]}"#,
        ),
        ("GET", "/api/workspaces/personal/commands") => Reply::json("200 OK", r#"{"commands":[]}"#),
        ("POST", "/api/workspaces/team%20room/conversations/c%201/secrets/s%201") => {
            if request.body().contains("\"cancelled\":true") {
                Reply::json("200 OK", r#"{"cancelled":true}"#)
            } else {
                Reply::json(
                    "200 OK",
                    r#"{"secret":{"name":"API_TOKEN"},"restartRequired":true}"#,
                )
            }
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client.fetch_commands("team room").expect("commands"),
        json!({
            "commands": [{
                "name": "review",
                "description": "Review diff",
                "argumentHint": "[paths]",
                "source": "workspace"
            }]
        })
    );
    assert_eq!(
        client
            .fetch_commands("")
            .expect("default workspace commands"),
        json!({"commands": []})
    );
    let input = json!({
        "value": "s3cret",
        "description": "token for builds",
        "hosts": ["api.example.com"],
        "scope": "workspace"
    });
    assert_eq!(
        client
            .answer_secret_request("team room", "c 1", "s 1", input.clone())
            .expect("answer secret request"),
        json!({"secret": {"name": "API_TOKEN"}, "restartRequired": true})
    );
    assert_eq!(
        client
            .cancel_secret_request("team room", "c 1", "s 1")
            .expect("cancel secret request"),
        json!({"cancelled": true})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/workspaces/team%20room/commands", None),
        ("GET", "/api/workspaces/personal/commands", None),
        (
            "POST",
            "/api/workspaces/team%20room/conversations/c%201/secrets/s%201",
            Some(input),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/conversations/c%201/secrets/s%201",
            Some(json!({"cancelled": true})),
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
fn command_and_secret_request_routes_preserve_refusal_sentence() {
    let sentence = "no secret request is waiting";
    let gateway = FakeGateway::start(move |_request| Reply::text("404 Not Found", sentence));
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let input = json!({
        "value": "s3cret",
        "description": "token for builds",
        "hosts": ["api.example.com"],
        "scope": "workspace"
    });

    assert_http_error(client.fetch_commands("personal"), 404, sentence);
    assert_http_error(
        client.answer_secret_request("personal", "c1", "s1", input),
        404,
        sentence,
    );
    assert_http_error(
        client.cancel_secret_request("personal", "c1", "s1"),
        404,
        sentence,
    );
    let requests = gateway.requests();
    assert_eq!(requests.len(), 3);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn people_routes_send_paths_bodies_and_percent_encode_emails() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/people") => {
            Reply::json("200 OK", r#"{"people":[{"email":"ana+ops@example.com"}]}"#)
        }
        ("POST", "/api/people") => Reply::json("200 OK", r#"{"op":"add"}"#),
        ("POST", "/api/people/ana%2Bops%40example.com/revoke") => {
            Reply::json("200 OK", r#"{"op":"revoke"}"#)
        }
        ("POST", "/api/people/ana%2Bops%40example.com/restore") => {
            Reply::json("200 OK", r#"{"op":"restore"}"#)
        }
        ("POST", "/api/people/ana%2Bops%40example.com/models") => {
            Reply::json("200 OK", r#"{"op":"models"}"#)
        }
        ("POST", "/api/people/ana%2Bops%40example.com/can_create") => {
            Reply::json("200 OK", r#"{"op":"can_create"}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);
    let email = "ana+ops@example.com";
    let models = vec![
        "anthropic/claude-sonnet".to_string(),
        "openai/gpt-5.2".to_string(),
    ];
    let add_body = json!({
        "email": "new@example.com",
        "name": "New Person",
        "models": ["anthropic/claude-sonnet"],
        "can_create": true
    });

    assert_eq!(
        client.list_people().expect("list people"),
        json!({"people": [{"email": "ana+ops@example.com"}]})
    );
    assert_eq!(
        client.add_person(add_body.clone()).expect("add person"),
        json!({"op": "add"})
    );
    assert_eq!(
        client.revoke_person(email).expect("revoke person"),
        json!({"op": "revoke"})
    );
    assert_eq!(
        client.restore_person(email).expect("restore person"),
        json!({"op": "restore"})
    );
    assert_eq!(
        client
            .set_person_models(email, &models)
            .expect("set person models"),
        json!({"op": "models"})
    );
    assert_eq!(
        client
            .set_person_can_create(email, false)
            .expect("set person can_create"),
        json!({"op": "can_create"})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/people", None),
        ("POST", "/api/people", Some(add_body)),
        (
            "POST",
            "/api/people/ana%2Bops%40example.com/revoke",
            Some(json!({})),
        ),
        (
            "POST",
            "/api/people/ana%2Bops%40example.com/restore",
            Some(json!({})),
        ),
        (
            "POST",
            "/api/people/ana%2Bops%40example.com/models",
            Some(json!({"models": models})),
        ),
        (
            "POST",
            "/api/people/ana%2Bops%40example.com/can_create",
            Some(json!({"can_create": false})),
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
fn update_routes_send_paths_bodies_and_preserve_json() {
    let gateway = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("GET", "/api/update/status") => Reply::json("200 OK", r#"{"current":"1.0.0"}"#),
        ("POST", "/api/update/check") => Reply::json("200 OK", r#"{"checking":false}"#),
        ("POST", "/api/update/apply") => Reply::json("200 OK", r#"{"applying":true}"#),
        ("POST", "/api/update/restart") => Reply::json("200 OK", r#"{"restarting":true}"#),
        ("POST", "/api/update/rollback") => Reply::json("200 OK", r#"{"current":"0.9.0"}"#),
        ("POST", "/api/update/settings") => {
            Reply::json("200 OK", r#"{"channel":"releases","autoCheck":true}"#)
        }
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client.update_status().expect("update status"),
        json!({"current": "1.0.0"})
    );
    assert_eq!(
        client.check_update().expect("check update"),
        json!({"checking": false})
    );
    assert_eq!(
        client.apply_update(None, None, None).expect("apply empty"),
        json!({"applying": true})
    );
    assert_eq!(
        client
            .apply_update(Some("v1.2.3"), Some("wait"), Some(true))
            .expect("apply options"),
        json!({"applying": true})
    );
    assert_eq!(
        client
            .apply_update(Some("v1.2.3"), None, Some(false))
            .expect("apply clean false"),
        json!({"applying": true})
    );
    assert_eq!(
        client
            .apply_update(None, Some("stop"), None)
            .expect("apply drain"),
        json!({"applying": true})
    );
    assert_eq!(
        client.restart_update().expect("restart update"),
        json!({"restarting": true})
    );
    assert_eq!(
        client.rollback_update().expect("rollback update"),
        json!({"current": "0.9.0"})
    );
    assert_eq!(
        client
            .set_update_settings(None, None)
            .expect("settings empty"),
        json!({"channel": "releases", "autoCheck": true})
    );
    assert_eq!(
        client
            .set_update_settings(Some("releases"), Some(true))
            .expect("settings both"),
        json!({"channel": "releases", "autoCheck": true})
    );
    assert_eq!(
        client
            .set_update_settings(Some("releases"), None)
            .expect("settings channel"),
        json!({"channel": "releases", "autoCheck": true})
    );
    assert_eq!(
        client
            .set_update_settings(None, Some(false))
            .expect("settings autoCheck"),
        json!({"channel": "releases", "autoCheck": true})
    );

    let requests = gateway.requests();
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/update/status", None),
        ("POST", "/api/update/check", Some(json!({}))),
        ("POST", "/api/update/apply", Some(json!({}))),
        (
            "POST",
            "/api/update/apply",
            Some(json!({"tag": "v1.2.3", "drain": "wait", "cleanVMs": true})),
        ),
        (
            "POST",
            "/api/update/apply",
            Some(json!({"tag": "v1.2.3", "cleanVMs": false})),
        ),
        ("POST", "/api/update/apply", Some(json!({"drain": "stop"}))),
        ("POST", "/api/update/restart", Some(json!({}))),
        ("POST", "/api/update/rollback", Some(json!({}))),
        ("POST", "/api/update/settings", Some(json!({}))),
        (
            "POST",
            "/api/update/settings",
            Some(json!({"channel": "releases", "autoCheck": true})),
        ),
        (
            "POST",
            "/api/update/settings",
            Some(json!({"channel": "releases"})),
        ),
        (
            "POST",
            "/api/update/settings",
            Some(json!({"autoCheck": false})),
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
fn update_release_routes_send_queries_paths_and_preserve_json() {
    let releases = r#"{"releases":[{"tag":"v1.2.3","prerelease":false,"relation":"newer"}]}"#;
    let release = r#"{"tag":"v1.2.3","name":"v1.2.3","relation":"newer"}"#;
    let notes = r#"{"notes":{"v1.2.3":"fixed a bug"}}"#;
    let gateway = FakeGateway::start(move |request| match (request.method(), request.target()) {
        ("GET", "/api/update/releases?limit=20") => Reply::json("200 OK", releases),
        ("GET", "/api/update/releases?limit=5&prerelease=1") => Reply::json("200 OK", releases),
        ("GET", "/api/update/releases/v1.2.3") => Reply::json("200 OK", release),
        ("GET", "/api/update/notes?tags=v1.2.3%2Cv1.2.4") => Reply::json("200 OK", notes),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let client = Client::with_cookie(&gateway.address, TOKEN);

    assert_eq!(
        client.update_releases(false, 20).expect("releases"),
        serde_json::from_str::<serde_json::Value>(releases).expect("releases json")
    );
    assert_eq!(
        client.update_releases(true, 5).expect("prereleases"),
        serde_json::from_str::<serde_json::Value>(releases).expect("releases json")
    );
    assert_eq!(
        client.update_release("v1.2.3").expect("release"),
        serde_json::from_str::<serde_json::Value>(release).expect("release json")
    );
    let tags = vec!["v1.2.3".to_string(), "v1.2.4".to_string()];
    assert_eq!(
        client.update_notes(&tags).expect("notes"),
        serde_json::from_str::<serde_json::Value>(notes).expect("notes json")
    );
    assert_eq!(
        client.update_notes(&[]).expect("no tags"),
        json!({"notes": {}})
    );

    let requests = gateway.requests();
    let cases = [
        ("GET", "/api/update/releases?limit=20"),
        ("GET", "/api/update/releases?limit=5&prerelease=1"),
        ("GET", "/api/update/releases/v1.2.3"),
        ("GET", "/api/update/notes?tags=v1.2.3%2Cv1.2.4"),
    ];
    assert_eq!(requests.len(), cases.len());
    for (request, (method, target)) in requests.iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(request.body(), "");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn slice8_routes_use_cookie_auth() {
    let gateway = FakeGateway::start(|request| {
        if request.header("cookie").as_deref() != Some("acornd_session=cookie-secret") {
            return Reply::text("401 Unauthorized", "cookie required");
        }
        match (request.method(), request.target()) {
            ("GET", "/api/runs") => Reply::json("200 OK", r#"{"runs":[]}"#),
            ("POST", "/api/workspaces/team%20room/members") => {
                Reply::json("200 OK", r#"{"workspaces":[]}"#)
            }
            ("DELETE", "/api/workspaces/team%20room/members/ana%2Bops%40example.com") => {
                Reply::json("200 OK", r#"{"workspaces":[]}"#)
            }
            ("GET", "/api/workspaces/site/support/bundle") => Reply::text("200 OK", "bundle")
                .with_header(
                    "Content-Disposition",
                    "attachment; filename=\"site.tar.gz\"",
                ),
            ("POST", "/api/people/ana%2Bops%40example.com/revoke") => {
                Reply::json("200 OK", r#"{"people":[]}"#)
            }
            ("POST", "/api/secrets") => Reply::json("200 OK", r#"{"secret":{}}"#),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let client = Client::with_cookie(&gateway.address, "cookie-secret");

    assert_eq!(client.list_runs().expect("runs"), json!({"runs": []}));
    assert_eq!(
        client
            .add_workspace_member("team room", "ana+ops@example.com")
            .expect("add member"),
        json!({"workspaces": []})
    );
    assert_eq!(
        client
            .remove_workspace_member("team room", "ana+ops@example.com")
            .expect("remove member"),
        json!({"workspaces": []})
    );
    assert_eq!(
        client.download_workspace_support("site").expect("bundle"),
        SupportBundle {
            filename: "site.tar.gz".to_string(),
            bytes: b"bundle".to_vec(),
        }
    );
    assert_eq!(
        client.revoke_person("ana+ops@example.com").expect("revoke"),
        json!({"people": []})
    );
    assert_eq!(
        client
            .put_secret("personal", "global", json!({"name": "x"}))
            .expect("put secret"),
        json!({"secret": {}})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 6);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-secret")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn slice8_routes_preserve_gateway_status_and_sentence_for_every_method() {
    let sentence = "contact admin: only an admin can change this install";
    let gateway = FakeGateway::start(move |_request| Reply::text("409 Conflict", sentence));
    let client = Client::with_cookie(&gateway.address, "wrong-token");
    let models = vec!["openai/gpt-5.2".to_string()];

    let results: Vec<Result<(), GatewayError>> = vec![
        client.create_workspace(json!({})).map(|_| ()),
        client.update_workspace("personal", json!({})).map(|_| ()),
        client.remove_workspace("personal").map(|_| ()),
        client
            .add_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        client
            .remove_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        client.workspace_support_preview("personal").map(|_| ()),
        client.download_workspace_support("personal").map(|_| ()),
        client.list_runs().map(|_| ()),
        client
            .set_workspace_default_model("personal", "openai", "gpt-5.2")
            .map(|_| ()),
        client
            .set_workspace_default_thinking("personal", "high")
            .map(|_| ()),
        client
            .set_workspace_default_agent("personal", "coder")
            .map(|_| ()),
        client.workspace_agents("personal").map(|_| ()),
        client.reload_agents("personal").map(|_| ()),
        client.list_secrets("personal").map(|_| ()),
        client
            .put_secret("personal", "global", json!({}))
            .map(|_| ()),
        client
            .rotate_secret("personal", "workspace", "name", "value")
            .map(|_| ()),
        client
            .delete_secret("personal", "global", "name")
            .map(|_| ()),
        client.list_people().map(|_| ()),
        client.add_person(json!({})).map(|_| ()),
        client.revoke_person("ana@example.com").map(|_| ()),
        client.restore_person("ana@example.com").map(|_| ()),
        client
            .set_person_models("ana@example.com", &models)
            .map(|_| ()),
        client
            .set_person_can_create("ana@example.com", true)
            .map(|_| ()),
        client.update_status().map(|_| ()),
        client.check_update().map(|_| ()),
        client.apply_update(None, None, None).map(|_| ()),
        client.restart_update().map(|_| ()),
        client.rollback_update().map(|_| ()),
        client.set_update_settings(None, None).map(|_| ()),
    ];
    assert_eq!(results.len(), 29);
    for result in results {
        assert_http_error(result, 409, sentence);
    }
    let requests = gateway.requests();
    assert_eq!(requests.len(), 29);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=wrong-token")
        );
    }
}
