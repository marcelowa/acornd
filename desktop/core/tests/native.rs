mod support;

use std::io::{self, Read};

use acornd_core::config::MemoryConfigStore;
use acornd_core::credentials::MemoryCredentialStore;
use acornd_core::gateway::Client;
use acornd_core::native::{
    BundleDestination, BundleReceipt, BytesUploadSource, CancelToken, MemoryBundleSink,
    SupportBundleSink, UploadSource, ATTACHMENT_TOO_LARGE, MAX_ATTACHMENT_BYTES, UPLOAD_CANCELLED,
};
use acornd_core::shell::GatewayService;
use support::{FakeGateway, Reply};

struct TrickleUploadSource {
    name: String,
    mime: String,
    bytes: Vec<u8>,
    size: Option<u64>,
}

struct TrickleReader {
    bytes: Vec<u8>,
    position: usize,
}

impl Read for TrickleReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.position >= self.bytes.len() || buf.is_empty() {
            return Ok(0);
        }
        buf[0] = self.bytes[self.position];
        self.position += 1;
        Ok(1)
    }
}

impl UploadSource for TrickleUploadSource {
    fn name(&self) -> &str {
        &self.name
    }

    fn mime(&self) -> &str {
        &self.mime
    }

    fn size(&self) -> Option<u64> {
        self.size
    }

    fn into_reader(self: Box<Self>) -> Result<Box<dyn Read + Send>, String> {
        Ok(Box::new(TrickleReader {
            bytes: self.bytes,
            position: 0,
        }))
    }
}

struct BrokenUploadSource;

impl UploadSource for BrokenUploadSource {
    fn name(&self) -> &str {
        "broken.bin"
    }

    fn mime(&self) -> &str {
        "application/octet-stream"
    }

    fn size(&self) -> Option<u64> {
        Some(1)
    }

    fn into_reader(self: Box<Self>) -> Result<Box<dyn Read + Send>, String> {
        Err("the chosen file can no longer be opened".to_string())
    }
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
fn shell_streams_an_upload_source_and_keeps_the_result() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        match (request.method(), request.target()) {
            ("POST", "/api/workspaces/team%20room/attachments") => Reply::json(
                "201 Created",
                r#"{"id":"att-1","name":"notes.txt","size":5,"mime":"text/plain"}"#,
            ),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    let uploaded = service
        .upload_attachment_source(
            "team room",
            Box::new(TrickleUploadSource {
                name: "notes.txt".to_string(),
                mime: "text/plain".to_string(),
                bytes: b"hello".to_vec(),
                size: Some(5),
            }),
            CancelToken::new(),
        )
        .expect("stream upload");
    assert_eq!(
        uploaded,
        serde_json::json!({
            "id": "att-1",
            "name": "notes.txt",
            "size": 5,
            "mime": "text/plain"
        })
    );

    let requests = gateway.requests();
    assert_eq!(requests.len(), 4);
    let upload = &requests[3];
    assert_eq!(upload.method(), "POST");
    assert_eq!(upload.target(), "/api/workspaces/team%20room/attachments");
    assert_eq!(
        upload.header("cookie").as_deref(),
        Some("acornd_session=secret-token")
    );
    let body = upload.body();
    assert!(body.contains("name=\"file\"; filename=\"notes.txt\""));
    assert!(body.contains("Content-Type: text/plain"));
    assert!(body.contains("\r\n\r\nhello\r\n"));
}

#[test]
fn upload_source_refuses_oversized_cancelled_and_unopenable_files_before_network() {
    let gateway = FakeGateway::start(|_request| {
        Reply::text("500 Internal Server Error", "unexpected request")
    });
    let client = Client::with_cookie(&gateway.address, "secret-token");

    let oversized = TrickleUploadSource {
        name: "big.bin".to_string(),
        mime: "application/octet-stream".to_string(),
        bytes: Vec::new(),
        size: Some(MAX_ATTACHMENT_BYTES + 1),
    };
    assert_eq!(
        client
            .upload_attachment_source("personal", Box::new(oversized), CancelToken::new())
            .expect_err("oversized")
            .to_string(),
        ATTACHMENT_TOO_LARGE
    );

    let cancel = CancelToken::new();
    cancel.cancel();
    assert_eq!(
        client
            .upload_attachment_source(
                "personal",
                Box::new(BytesUploadSource::new("a.txt", "text/plain", b"a")),
                cancel,
            )
            .expect_err("cancelled")
            .to_string(),
        UPLOAD_CANCELLED
    );

    assert_eq!(
        client
            .upload_attachment_source("personal", Box::new(BrokenUploadSource), CancelToken::new())
            .expect_err("unopenable")
            .to_string(),
        "the chosen file can no longer be opened"
    );
    assert!(gateway.requests().is_empty());
}

#[test]
fn shell_delivers_workspace_support_to_the_host_sink() {
    let gateway = FakeGateway::start(|request| {
        if let Some(reply) = handshake(request) {
            return reply;
        }
        match (request.method(), request.target()) {
            ("GET", "/api/workspaces/site/support/bundle") => Reply::text("200 OK", "bundle")
                .with_header(
                    "Content-Disposition",
                    "attachment; filename=\"acornd-support-site.tar.gz\"",
                ),
            _ => Reply::text("404 Not Found", "no route"),
        }
    });
    let service = GatewayService::new(MemoryConfigStore::new(), MemoryCredentialStore::new());
    service
        .connect(&gateway.address, "secret-token", Some("Alpha"))
        .expect("connect");

    let share = MemoryBundleSink::share_sheet();
    assert_eq!(share.destination(), BundleDestination::ShareSheet);
    assert_eq!(
        service
            .deliver_workspace_support("site", &share)
            .expect("share bundle"),
        BundleReceipt::Shared
    );
    assert_eq!(
        share.delivered(),
        vec![("acornd-support-site.tar.gz".to_string(), b"bundle".to_vec())]
    );

    let save = MemoryBundleSink::save_to("/saved/acornd-support-site.tar.gz");
    assert_eq!(save.destination(), BundleDestination::SaveToFile);
    assert_eq!(
        service
            .deliver_workspace_support("site", &save)
            .expect("save bundle"),
        BundleReceipt::Saved {
            path: "/saved/acornd-support-site.tar.gz".to_string()
        }
    );
    assert_eq!(
        save.delivered(),
        vec![("acornd-support-site.tar.gz".to_string(), b"bundle".to_vec())]
    );
    assert_eq!(gateway.requests().len(), 5);
}
