mod support;

use acornd_core::config::{
    ConfigStore, CredentialKind, GatewayConfig, MemoryConfigStore, SavedGateway,
};
use acornd_core::credentials::{CredentialStore, MemoryCredentialStore};
use acornd_core::gateway::{SessionInfo, SupportBundle};
use acornd_core::shell::{GatewayService, GatewayState, NOT_CONNECTED};
use serde_json::json;
use support::{FakeGateway, Reply};

const AUTH_SENTENCE: &str =
    "this console needs to know who is calling: no install token in the Authorization header";

fn connect_service(gateway: &FakeGateway) -> GatewayService {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");
    service
}

fn handshake(request: &support::Request) -> Option<Reply> {
    match (request.method(), request.target()) {
        ("POST", "/api/session/token") => Some(
            Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
            )
            .with_header(
                "Set-Cookie",
                "acornd_session=secret-token; Path=/; HttpOnly",
            ),
        ),
        ("GET", "/api/session") => Some(Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        )),
        ("GET", "/api/workspaces") => Some(Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
        )),
        _ => None,
    }
}

#[test]
fn slice8_workspace_and_runs_commands_wrap_the_active_client() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        match (request.method(), request.target()) {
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
            ("GET", "/api/workspaces/site/support/bundle") => Reply::text("200 OK", "bundle")
                .with_header(
                    "Content-Disposition",
                    "attachment; filename=\"acornd-support-site-20261217-120000.tar.gz\"",
                ),
            ("GET", "/api/runs") => Reply::json("200 OK", r#"{"runs":[{"id":"r1"}]}"#),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = connect_service(&gateway);
    let create_body = json!({"name": "room", "engine": "bwrap"});
    let patch = json!({
        "title": "Renamed",
        "keep_alive": true,
        "disable_devices": true
    });

    assert_eq!(
        service
            .create_workspace(create_body.clone())
            .expect("create workspace"),
        json!({"op": "create"})
    );
    assert_eq!(
        service
            .update_workspace("team room", patch.clone())
            .expect("update workspace"),
        json!({"op": "update"})
    );
    assert_eq!(
        service
            .remove_workspace("team room")
            .expect("remove workspace"),
        json!({"op": "remove"})
    );
    assert_eq!(
        service
            .add_workspace_member("team room", "ana+ops@example.com")
            .expect("add member"),
        json!({"op": "add-member"})
    );
    assert_eq!(
        service
            .remove_workspace_member("team room", "ana+ops@example.com")
            .expect("remove member"),
        json!({"op": "remove-member"})
    );
    assert_eq!(
        service
            .workspace_support_preview("team room")
            .expect("support preview"),
        json!({"workspace": "team room"})
    );
    assert_eq!(
        service
            .download_workspace_support("site")
            .expect("support bundle"),
        SupportBundle {
            filename: "acornd-support-site-20261217-120000.tar.gz".to_string(),
            bytes: b"bundle".to_vec(),
        }
    );
    assert_eq!(
        service.list_runs().expect("list runs"),
        json!({"runs": [{"id": "r1"}]})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 11);
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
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
        ("GET", "/api/workspaces/site/support/bundle", None),
        ("GET", "/api/runs", None),
    ];
    for (request, (method, target, body)) in requests[3..].iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        match body {
            Some(body) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
            }
            None => assert_eq!(request.body(), ""),
        }
    }
}

#[test]
fn slice8_settings_agents_secrets_people_and_update_commands_wrap_the_active_client() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        Reply::json("200 OK", &format!(r#"{{"path":"{}"}}"#, request.target()))
    });
    let service = connect_service(&gateway);
    let models = vec![
        "anthropic/claude-sonnet".to_string(),
        "openai/gpt-5.2".to_string(),
    ];
    let workspace_body = json!({"name": "token", "value": "abc", "allowEnv": true});
    let global_body = json!({"name": "token", "value": "xyz", "hosts": ["api.example.com"]});
    let add_body = json!({"email": "new@example.com", "name": "New", "can_create": true});

    assert_eq!(
        service
            .set_workspace_default_model("team room", "anthropic", "claude-sonnet")
            .expect("default model"),
        json!({"path": "/api/workspaces/team%20room/default-model"})
    );
    assert_eq!(
        service
            .set_workspace_default_thinking("team room", "high")
            .expect("default thinking"),
        json!({"path": "/api/workspaces/team%20room/default-thinking"})
    );
    assert_eq!(
        service
            .set_workspace_default_agent("team room", "reviewer")
            .expect("default agent"),
        json!({"path": "/api/workspaces/team%20room/default-agent"})
    );
    assert_eq!(
        service.workspace_agents("team room").expect("agents"),
        json!({"path": "/api/workspaces/team%20room/agents"})
    );
    assert_eq!(
        service.reload_agents("team room").expect("reload agents"),
        json!({"path": "/api/workspaces/team%20room/agents/reload"})
    );
    assert_eq!(
        service.list_secrets("team room").expect("list secrets"),
        json!({"path": "/api/workspaces/team%20room/secrets"})
    );
    assert_eq!(
        service
            .put_secret("team room", "global", global_body.clone())
            .expect("put global secret"),
        json!({"path": "/api/secrets"})
    );
    assert_eq!(
        service
            .put_secret("team room", "workspace", workspace_body.clone())
            .expect("put workspace secret"),
        json!({"path": "/api/workspaces/team%20room/secrets"})
    );
    assert_eq!(
        service
            .rotate_secret("team room", "global", "api/token@prod", "v1")
            .expect("rotate global secret"),
        json!({"path": "/api/secrets/api%2Ftoken%40prod/rotate"})
    );
    assert_eq!(
        service
            .rotate_secret("team room", "workspace", "api/token@prod", "v2")
            .expect("rotate workspace secret"),
        json!({"path": "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod/rotate"})
    );
    assert_eq!(
        service
            .delete_secret("team room", "global", "api/token@prod")
            .expect("delete global secret"),
        json!({"path": "/api/secrets/api%2Ftoken%40prod"})
    );
    assert_eq!(
        service
            .delete_secret("team room", "workspace", "api/token@prod")
            .expect("delete workspace secret"),
        json!({"path": "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod"})
    );
    assert_eq!(
        service.list_people().expect("list people"),
        json!({"path": "/api/people"})
    );
    assert_eq!(
        service.add_person(add_body.clone()).expect("add person"),
        json!({"path": "/api/people"})
    );
    assert_eq!(
        service
            .revoke_person("ana+ops@example.com")
            .expect("revoke person"),
        json!({"path": "/api/people/ana%2Bops%40example.com/revoke"})
    );
    assert_eq!(
        service
            .restore_person("ana+ops@example.com")
            .expect("restore person"),
        json!({"path": "/api/people/ana%2Bops%40example.com/restore"})
    );
    assert_eq!(
        service
            .set_person_models("ana+ops@example.com", &models)
            .expect("person models"),
        json!({"path": "/api/people/ana%2Bops%40example.com/models"})
    );
    assert_eq!(
        service
            .set_person_can_create("ana+ops@example.com", true)
            .expect("person can_create"),
        json!({"path": "/api/people/ana%2Bops%40example.com/can_create"})
    );
    assert_eq!(
        service.update_status().expect("update status"),
        json!({"path": "/api/update/status"})
    );
    assert_eq!(
        service.check_update().expect("check update"),
        json!({"path": "/api/update/check"})
    );
    assert_eq!(
        service.apply_update(None, None, None).expect("apply empty"),
        json!({"path": "/api/update/apply"})
    );
    assert_eq!(
        service
            .apply_update(
                Some("v1.2.3".to_string()),
                Some("wait".to_string()),
                Some(true)
            )
            .expect("apply options"),
        json!({"path": "/api/update/apply"})
    );
    assert_eq!(
        service.restart_update().expect("restart update"),
        json!({"path": "/api/update/restart"})
    );
    assert_eq!(
        service.rollback_update().expect("rollback update"),
        json!({"path": "/api/update/rollback"})
    );
    assert_eq!(
        service
            .set_update_settings(None, None)
            .expect("settings empty"),
        json!({"path": "/api/update/settings"})
    );
    assert_eq!(
        service
            .set_update_settings(Some("releases".to_string()), Some(false))
            .expect("settings value"),
        json!({"path": "/api/update/settings"})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 29);
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        (
            "POST",
            "/api/workspaces/team%20room/default-model",
            Some(json!({"provider": "anthropic", "modelId": "claude-sonnet"})),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/default-thinking",
            Some(json!({"level": "high"})),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/default-agent",
            Some(json!({"definition": "reviewer"})),
        ),
        ("GET", "/api/workspaces/team%20room/agents", None),
        (
            "POST",
            "/api/workspaces/team%20room/agents/reload",
            Some(json!({})),
        ),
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
            Some(json!({"value": "v1"})),
        ),
        (
            "POST",
            "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod/rotate",
            Some(json!({"value": "v2"})),
        ),
        ("DELETE", "/api/secrets/api%2Ftoken%40prod", None),
        (
            "DELETE",
            "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod",
            None,
        ),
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
            Some(json!({"can_create": true})),
        ),
        ("GET", "/api/update/status", None),
        ("POST", "/api/update/check", Some(json!({}))),
        ("POST", "/api/update/apply", Some(json!({}))),
        (
            "POST",
            "/api/update/apply",
            Some(json!({"tag": "v1.2.3", "drain": "wait", "cleanVMs": true})),
        ),
        ("POST", "/api/update/restart", Some(json!({}))),
        ("POST", "/api/update/rollback", Some(json!({}))),
        ("POST", "/api/update/settings", Some(json!({}))),
        (
            "POST",
            "/api/update/settings",
            Some(json!({"channel": "releases", "autoCheck": false})),
        ),
    ];
    assert_eq!(requests[3..].len(), cases.len());
    for (request, (method, target, body)) in requests[3..].iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        match body {
            Some(body) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
            }
            None => assert_eq!(request.body(), ""),
        }
    }
}

#[test]
fn slice8_command_and_secret_request_commands_wrap_the_active_client() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        match (request.method(), request.target()) {
            ("GET", "/api/workspaces/team%20room/commands") => Reply::json(
                "200 OK",
                r#"{"commands":[{"name":"compact","description":"Compact the context now","source":"builtin"}]}"#,
            ),
            ("POST", "/api/workspaces/team%20room/conversations/c%201/secrets/s%201") => {
                if request.body().contains("\"cancelled\":true") {
                    Reply::json("200 OK", r#"{"cancelled":true}"#)
                } else {
                    Reply::json("200 OK", r#"{"restartRequired":true}"#)
                }
            }
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = connect_service(&gateway);
    let input = json!({
        "value": "s3cret",
        "description": "token for builds",
        "hosts": ["api.example.com"],
        "scope": "workspace"
    });

    assert_eq!(
        service.fetch_commands("team room").expect("fetch commands"),
        json!({
            "commands": [{
                "name": "compact",
                "description": "Compact the context now",
                "source": "builtin"
            }]
        })
    );
    assert_eq!(
        service
            .answer_secret_request("team room", "c 1", "s 1", input.clone())
            .expect("answer secret request"),
        json!({"restartRequired": true})
    );
    assert_eq!(
        service
            .cancel_secret_request("team room", "c 1", "s 1")
            .expect("cancel secret request"),
        json!({"cancelled": true})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 6);
    for request in &requests[1..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
    let cases: Vec<(&str, &str, Option<serde_json::Value>)> = vec![
        ("GET", "/api/workspaces/team%20room/commands", None),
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
    for (request, (method, target, body)) in requests[3..].iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        match body {
            Some(body) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(request.body()).expect("request body json");
                assert_eq!(parsed, body, "request {request:?}");
            }
            None => assert_eq!(request.body(), ""),
        }
    }
}

#[test]
fn slice8_commands_require_a_connection() {
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    let models = vec!["openai/gpt-5.2".to_string()];
    let results: Vec<Result<(), String>> = vec![
        service.create_workspace(json!({})).map(|_| ()),
        service.update_workspace("personal", json!({})).map(|_| ()),
        service.remove_workspace("personal").map(|_| ()),
        service
            .add_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        service
            .remove_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        service.workspace_support_preview("personal").map(|_| ()),
        service.download_workspace_support("personal").map(|_| ()),
        service.list_runs().map(|_| ()),
        service
            .set_workspace_default_model("personal", "openai", "gpt-5.2")
            .map(|_| ()),
        service
            .set_workspace_default_thinking("personal", "high")
            .map(|_| ()),
        service
            .set_workspace_default_agent("personal", "coder")
            .map(|_| ()),
        service.workspace_agents("personal").map(|_| ()),
        service.reload_agents("personal").map(|_| ()),
        service.fetch_commands("personal").map(|_| ()),
        service
            .answer_secret_request("personal", "c1", "s1", json!({}))
            .map(|_| ()),
        service
            .cancel_secret_request("personal", "c1", "s1")
            .map(|_| ()),
        service.list_secrets("personal").map(|_| ()),
        service
            .put_secret("personal", "global", json!({}))
            .map(|_| ()),
        service
            .rotate_secret("personal", "workspace", "name", "value")
            .map(|_| ()),
        service
            .delete_secret("personal", "global", "name")
            .map(|_| ()),
        service.list_people().map(|_| ()),
        service.add_person(json!({})).map(|_| ()),
        service.revoke_person("ana@example.com").map(|_| ()),
        service.restore_person("ana@example.com").map(|_| ()),
        service
            .set_person_models("ana@example.com", &models)
            .map(|_| ()),
        service
            .set_person_can_create("ana@example.com", true)
            .map(|_| ()),
        service.update_status().map(|_| ()),
        service.update_releases(false, 20).map(|_| ()),
        service.update_release("v1.2.3").map(|_| ()),
        service.update_notes(&["v1.2.3".to_string()]).map(|_| ()),
        service.check_update().map(|_| ()),
        service.apply_update(None, None, None).map(|_| ()),
        service.restart_update().map(|_| ()),
        service.rollback_update().map(|_| ()),
        service.set_update_settings(None, None).map(|_| ()),
    ];
    assert_eq!(results.len(), 35);
    for result in results {
        assert_eq!(result, Err(NOT_CONNECTED.to_string()));
    }
}

#[test]
fn slice8_secret_commands_reject_invalid_scope_before_a_request() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        Reply::text("500 Internal Server Error", "unused")
    });
    let service = connect_service(&gateway);
    let results = [
        service.put_secret("team room", "everywhere", json!({"name": "x"})),
        service.rotate_secret("team room", "everywhere", "x", "value"),
        service.delete_secret("team room", "everywhere", "x"),
    ];
    for result in results {
        assert_eq!(result, Err("scope must be global or workspace".to_string()));
    }
    assert_eq!(gateway.requests().len(), 3);
}

#[test]
fn slice8_commands_use_cookie_auth_after_restore() {
    let gateway = FakeGateway::start(|request| {
        if request.header("cookie").as_deref() != Some("acornd_session=cookie-a") {
            return Reply::text("401 Unauthorized", AUTH_SENTENCE);
        }
        match (request.method(), request.target()) {
            ("GET", "/api/session") => Reply::json(
                "200 OK",
                r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
            ),
            ("GET", "/api/workspaces") => Reply::json(
                "200 OK",
                r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
            ),
            ("GET", "/api/runs") => Reply::json("200 OK", r#"{"runs":[]}"#),
            ("DELETE", "/api/workspaces/team%20room/members/ana%2Bops%40example.com") => {
                Reply::json("200 OK", r#"{"workspaces":[]}"#)
            }
            ("DELETE", "/api/workspaces/team%20room/secrets/api%2Ftoken%40prod") => {
                Reply::json("200 OK", r#"{"deleted":"api/token@prod"}"#)
            }
            ("GET", "/api/workspaces/site/support/bundle") => Reply::text("200 OK", "bundle")
                .with_header(
                    "Content-Disposition",
                    "attachment; filename=\"site.tar.gz\"",
                ),
            ("POST", "/api/people/ana%2Bops%40example.com/revoke") => {
                Reply::json("200 OK", r#"{"people":[]}"#)
            }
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

    assert_eq!(service.list_runs().expect("list runs"), json!({"runs": []}));
    assert_eq!(
        service
            .remove_workspace_member("team room", "ana+ops@example.com")
            .expect("remove member"),
        json!({"workspaces": []})
    );
    assert_eq!(
        service
            .delete_secret("team room", "workspace", "api/token@prod")
            .expect("delete secret"),
        json!({"deleted": "api/token@prod"})
    );
    assert_eq!(
        service
            .download_workspace_support("site")
            .expect("support bundle"),
        SupportBundle {
            filename: "site.tar.gz".to_string(),
            bytes: b"bundle".to_vec(),
        }
    );
    assert_eq!(
        service
            .revoke_person("ana+ops@example.com")
            .expect("revoke person"),
        json!({"people": []})
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 7);
    for request in &requests {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=cookie-a")
        );
        assert_eq!(request.header("authorization"), None);
    }
}

#[test]
fn slice8_commands_preserve_the_gateway_sentence() {
    let sentence = "contact admin: only an admin can change this install";
    let gateway = FakeGateway::start(move |request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        Reply::text("409 Conflict", sentence)
    });
    let service = connect_service(&gateway);
    let models = vec!["openai/gpt-5.2".to_string()];

    let results: Vec<Result<(), String>> = vec![
        service.create_workspace(json!({})).map(|_| ()),
        service.update_workspace("personal", json!({})).map(|_| ()),
        service.remove_workspace("personal").map(|_| ()),
        service
            .add_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        service
            .remove_workspace_member("personal", "ana@example.com")
            .map(|_| ()),
        service.workspace_support_preview("personal").map(|_| ()),
        service.download_workspace_support("personal").map(|_| ()),
        service.list_runs().map(|_| ()),
        service
            .set_workspace_default_model("personal", "openai", "gpt-5.2")
            .map(|_| ()),
        service
            .set_workspace_default_thinking("personal", "high")
            .map(|_| ()),
        service
            .set_workspace_default_agent("personal", "coder")
            .map(|_| ()),
        service.workspace_agents("personal").map(|_| ()),
        service.reload_agents("personal").map(|_| ()),
        service.list_secrets("personal").map(|_| ()),
        service
            .put_secret("personal", "global", json!({}))
            .map(|_| ()),
        service
            .rotate_secret("personal", "workspace", "name", "value")
            .map(|_| ()),
        service
            .delete_secret("personal", "global", "name")
            .map(|_| ()),
        service.list_people().map(|_| ()),
        service.add_person(json!({})).map(|_| ()),
        service.revoke_person("ana@example.com").map(|_| ()),
        service.restore_person("ana@example.com").map(|_| ()),
        service
            .set_person_models("ana@example.com", &models)
            .map(|_| ()),
        service
            .set_person_can_create("ana@example.com", true)
            .map(|_| ()),
        service.update_status().map(|_| ()),
        service.update_releases(false, 20).map(|_| ()),
        service.update_release("v1.2.3").map(|_| ()),
        service.update_notes(&["v1.2.3".to_string()]).map(|_| ()),
        service.check_update().map(|_| ()),
        service.apply_update(None, None, None).map(|_| ()),
        service.restart_update().map(|_| ()),
        service.rollback_update().map(|_| ()),
        service.set_update_settings(None, None).map(|_| ()),
    ];
    assert_eq!(results.len(), 32);
    for result in results {
        assert_eq!(result, Err(sentence.to_string()));
    }

    let requests = gateway.requests();
    assert_eq!(requests.len(), 35);
    for request in &requests[3..] {
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}
#[test]
fn update_release_commands_wrap_active_client_and_preserve_json() {
    let releases = r#"{"releases":[{"tag":"v1.2.3","prerelease":false,"relation":"newer"}]}"#;
    let release = r#"{"tag":"v1.2.3","name":"v1.2.3","relation":"newer"}"#;
    let notes = r#"{"notes":{"v1.2.3":"fixed a bug"}}"#;
    let gateway = FakeGateway::start(move |request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        match (request.method(), request.target()) {
            ("GET", "/api/update/releases?limit=20") => Reply::json("200 OK", releases),
            ("GET", "/api/update/releases?limit=5&prerelease=1") => Reply::json("200 OK", releases),
            ("GET", "/api/update/releases/v1.2.3") => Reply::json("200 OK", release),
            ("GET", "/api/update/notes?tags=v1.2.3%2Cv1.2.4") => Reply::json("200 OK", notes),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = connect_service(&gateway);

    assert_eq!(
        service.update_releases(false, 20).expect("releases"),
        json!({"releases": [{"tag": "v1.2.3", "prerelease": false, "relation": "newer"}]})
    );
    assert_eq!(
        service.update_releases(true, 5).expect("prereleases"),
        json!({"releases": [{"tag": "v1.2.3", "prerelease": false, "relation": "newer"}]})
    );
    assert_eq!(
        service.update_release("v1.2.3").expect("release"),
        json!({"tag": "v1.2.3", "name": "v1.2.3", "relation": "newer"})
    );
    let tags = vec!["v1.2.3".to_string(), "v1.2.4".to_string()];
    assert_eq!(
        service.update_notes(&tags).expect("notes"),
        json!({"notes": {"v1.2.3": "fixed a bug"}})
    );
    assert_eq!(
        service.update_notes(&[]).expect("no tags"),
        json!({"notes": {}})
    );

    let requests = gateway.requests();
    let cases = [
        ("GET", "/api/update/releases?limit=20"),
        ("GET", "/api/update/releases?limit=5&prerelease=1"),
        ("GET", "/api/update/releases/v1.2.3"),
        ("GET", "/api/update/notes?tags=v1.2.3%2Cv1.2.4"),
    ];
    assert_eq!(requests.len(), 3 + cases.len());
    for (request, (method, target)) in requests[3..].iter().zip(cases) {
        assert_eq!(request.method(), method, "request {request:?}");
        assert_eq!(request.target(), target, "request {request:?}");
        assert_eq!(
            request.header("cookie").as_deref(),
            Some("acornd_session=secret-token")
        );
    }
}

#[test]
fn sign_out_clears_active_credential_and_keeps_other_gateways() {
    let gateway_a = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/session/token") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        )
        .with_header("Set-Cookie", "acornd_session=token-a; Path=/; HttpOnly"),
        ("GET", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":true}"#,
        ),
        ("GET", "/api/workspaces") => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
        ),
        ("DELETE", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"a@example.com","email":"","signedIn":false}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let gateway_b = FakeGateway::start(|request| match (request.method(), request.target()) {
        ("POST", "/api/session/token") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"b@example.com","email":"","signedIn":true}"#,
        )
        .with_header("Set-Cookie", "acornd_session=token-b; Path=/; HttpOnly"),
        ("GET", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"b@example.com","email":"","signedIn":true}"#,
        ),
        ("GET", "/api/workspaces") => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
        ),
        ("DELETE", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"b@example.com","email":"","signedIn":false}"#,
        ),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config.clone(), credentials.clone());
    service
        .connect(&gateway_a.address, "token-a", Some("Alpha"))
        .expect("connect alpha");
    service
        .connect(&gateway_b.address, "token-b", Some("Beta"))
        .expect("connect beta");

    let session = service.sign_out().expect("sign out");
    assert_eq!(
        session,
        SessionInfo {
            setup: false,
            owner: "b@example.com".to_string(),
            email: String::new(),
            signed_in: false,
            verified: false,
        }
    );
    assert_eq!(
        credentials.get_token("alpha").expect("token a"),
        Some("token-a".to_string())
    );
    assert_eq!(credentials.get_token("beta").expect("token b"), None);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let store = service.gateways_state().expect("store");
    assert_eq!(store.active_id.as_deref(), Some("beta"));
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "beta")
            .expect("beta row")
            .state,
        GatewayState::Unauthorized
    );
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "beta")
            .expect("beta row")
            .email,
        None
    );
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "alpha")
            .expect("alpha row")
            .state,
        GatewayState::Saved
    );
    let saved = config.load().expect("config");
    assert_eq!(saved.gateways.len(), 2);
    assert_eq!(saved.active_id.as_deref(), Some("beta"));

    let requests = gateway_b.requests();
    let delete = requests.last().expect("delete request");
    assert_eq!(delete.method(), "DELETE");
    assert_eq!(delete.target(), "/api/session");
    assert_eq!(
        delete.header("cookie").as_deref(),
        Some("acornd_session=token-b")
    );
    assert_eq!(gateway_a.requests().len(), 3);
}

#[test]
fn sign_out_clears_credential_even_when_gateway_refuses() {
    let sentence = "gateway request failed: offline";
    let gateway = FakeGateway::start(move |request| match (request.method(), request.target()) {
        ("POST", "/api/session/token") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        )
        .with_header(
            "Set-Cookie",
            "acornd_session=secret-token; Path=/; HttpOnly",
        ),
        ("GET", "/api/session") => Reply::json(
            "200 OK",
            r#"{"setup":false,"owner":"owner@example.com","email":"","signedIn":true}"#,
        ),
        ("GET", "/api/workspaces") => Reply::json(
            "200 OK",
            r#"{"workspacesDir":"/srv/ws","workspaces":[],"engines":[]}"#,
        ),
        ("DELETE", "/api/session") => Reply::text("502 Bad Gateway", sentence),
        _ => Reply::text("404 Not Found", "no route"),
    });
    let config = MemoryConfigStore::new();
    let credentials = MemoryCredentialStore::new();
    let service = GatewayService::new(config, credentials.clone());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    assert_eq!(service.sign_out(), Err(sentence.to_string()));
    assert_eq!(credentials.get_token("alpha").expect("token"), None);
    assert_eq!(
        service.load_workspace("personal"),
        Err(NOT_CONNECTED.to_string())
    );
    let store = service.gateways_state().expect("store");
    assert_eq!(
        store
            .gateways
            .iter()
            .find(|gateway| gateway.id == "alpha")
            .expect("alpha row")
            .state,
        GatewayState::Unauthorized
    );
}
