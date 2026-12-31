//! Contracts for native host features. Platform adapters implement these traits; the shell and
//! tests use the same types, so mobile work does not need OS APIs in this crate.

use std::collections::VecDeque;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// The per-file attachment cap shared with the gateway.
pub const MAX_ATTACHMENT_BYTES: u64 = 100 * 1024 * 1024;
/// The gateway's sentence when a file is over the attachment cap.
pub const ATTACHMENT_TOO_LARGE: &str = "one file carries 100 MB at most";
/// The sentence returned when an upload is cancelled.
pub const UPLOAD_CANCELLED: &str = "upload was cancelled";

/// A cancellation flag shared between a running command and the caller that cancels it.
#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    cancelled: Arc<AtomicBool>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

/// One chosen file whose bytes stream to the gateway instead of crossing IPC as an array.
pub trait UploadSource: Send {
    fn name(&self) -> &str;
    fn mime(&self) -> &str;
    fn size(&self) -> Option<u64>;
    fn into_reader(self: Box<Self>) -> Result<Box<dyn Read + Send>, String>;
}

/// Refuses a declared size over the per-file cap before any bytes are read.
pub fn check_upload_size(size: Option<u64>) -> Result<(), String> {
    match size {
        Some(size) if size > MAX_ATTACHMENT_BYTES => Err(ATTACHMENT_TOO_LARGE.to_string()),
        _ => Ok(()),
    }
}

/// In-memory bytes: what the desktop bridge already has and what tests use.
pub struct BytesUploadSource {
    name: String,
    mime: String,
    bytes: Vec<u8>,
}

impl BytesUploadSource {
    pub fn new(
        name: impl Into<String>,
        mime: impl Into<String>,
        bytes: impl Into<Vec<u8>>,
    ) -> Self {
        Self {
            name: name.into(),
            mime: mime.into(),
            bytes: bytes.into(),
        }
    }
}

impl UploadSource for BytesUploadSource {
    fn name(&self) -> &str {
        &self.name
    }

    fn mime(&self) -> &str {
        &self.mime
    }

    fn size(&self) -> Option<u64> {
        Some(self.bytes.len() as u64)
    }

    fn into_reader(self: Box<Self>) -> Result<Box<dyn Read + Send>, String> {
        Ok(Box::new(std::io::Cursor::new(self.bytes)))
    }
}

/// Native file picker contract. `Ok(None)` means the person cancelled the picker.
pub trait FilePicker: Send + Sync {
    fn pick_file(&self) -> Result<Option<Box<dyn UploadSource>>, String>;
}

/// Scripted picker for tests.
#[derive(Default)]
pub struct MemoryFilePicker {
    picks: Mutex<VecDeque<Result<Option<Box<dyn UploadSource>>, String>>>,
}

impl MemoryFilePicker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push_file(&self, source: Box<dyn UploadSource>) {
        self.picks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push_back(Ok(Some(source)));
    }

    pub fn push_cancel(&self) {
        self.picks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push_back(Ok(None));
    }

    pub fn push_error(&self, sentence: impl Into<String>) {
        self.picks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push_back(Err(sentence.into()));
    }
}

impl FilePicker for MemoryFilePicker {
    fn pick_file(&self) -> Result<Option<Box<dyn UploadSource>>, String> {
        self.picks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .pop_front()
            .unwrap_or(Ok(None))
    }
}

/// Where a support bundle goes on the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BundleDestination {
    ShareSheet,
    SaveToFile,
}

/// What delivering a bundle did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BundleReceipt {
    Shared,
    Saved { path: String },
}

/// Delivers a downloaded support bundle to the host's destination.
pub trait SupportBundleSink: Send + Sync {
    fn destination(&self) -> BundleDestination;
    fn deliver(&self, filename: &str, bytes: &[u8]) -> Result<BundleReceipt, String>;
}

enum MemoryBundleMode {
    ShareSheet,
    SaveToFile(String),
}

/// In-memory destination for tests: records each delivered bundle and returns its receipt.
pub struct MemoryBundleSink {
    mode: MemoryBundleMode,
    delivered: Mutex<Vec<(String, Vec<u8>)>>,
}

impl MemoryBundleSink {
    pub fn share_sheet() -> Self {
        Self {
            mode: MemoryBundleMode::ShareSheet,
            delivered: Mutex::new(Vec::new()),
        }
    }

    pub fn save_to(path: impl Into<String>) -> Self {
        Self {
            mode: MemoryBundleMode::SaveToFile(path.into()),
            delivered: Mutex::new(Vec::new()),
        }
    }

    pub fn delivered(&self) -> Vec<(String, Vec<u8>)> {
        self.delivered
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl SupportBundleSink for MemoryBundleSink {
    fn destination(&self) -> BundleDestination {
        match self.mode {
            MemoryBundleMode::ShareSheet => BundleDestination::ShareSheet,
            MemoryBundleMode::SaveToFile(_) => BundleDestination::SaveToFile,
        }
    }

    fn deliver(&self, filename: &str, bytes: &[u8]) -> Result<BundleReceipt, String> {
        self.delivered
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((filename.to_string(), bytes.to_vec()));
        match &self.mode {
            MemoryBundleMode::ShareSheet => Ok(BundleReceipt::Shared),
            MemoryBundleMode::SaveToFile(path) => Ok(BundleReceipt::Saved { path: path.clone() }),
        }
    }
}

/// Content for one local notification. The shell supplies real fields; no fixture copy lives in
/// core.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalNotification {
    pub title: String,
    pub body: String,
}

/// How a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunOutcome {
    Finished,
    Failed,
    ActionRequired,
}

/// The real fields of a run that just ended. It carries no prompt, message or secret text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFinished {
    pub workspace: String,
    pub conversation: String,
    pub session_title: String,
    pub outcome: RunOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<u64>,
}

impl RunFinished {
    /// Build the notification from the run's own title and duration, never a fixed sample.
    pub fn notification(&self) -> LocalNotification {
        let title = match self.outcome {
            RunOutcome::Finished => "Run finished",
            RunOutcome::Failed => "Run failed",
            RunOutcome::ActionRequired => "Action required",
        };
        let subject = self.session_title.trim();
        let subject = if subject.is_empty() {
            self.workspace.trim()
        } else {
            subject
        };
        let mut body = subject.to_string();
        if let Some(seconds) = self.duration_seconds {
            body.push_str(" — ");
            body.push_str(&format_duration(seconds));
        }
        LocalNotification {
            title: title.to_string(),
            body,
        }
    }
}

/// A conversation is waiting for a secret. It carries no secret name, value or host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretNeeded {
    pub workspace: String,
    pub conversation: String,
    pub session_title: String,
}

impl SecretNeeded {
    /// A fixed title, and the conversation's title (or the workspace) as the body.
    pub fn notification(&self) -> LocalNotification {
        let subject = self.session_title.trim();
        let subject = if subject.is_empty() {
            self.workspace.trim()
        } else {
            subject
        };
        LocalNotification {
            title: "Needs a secret".to_string(),
            body: subject.to_string(),
        }
    }
}

fn format_duration(seconds: u64) -> String {
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let minutes = seconds / 60;
    if minutes < 60 {
        return format!("{minutes}m {:02}s", seconds % 60);
    }
    format!("{}h {:02}m", minutes / 60, minutes % 60)
}

/// Shows local notifications while the app runs.
pub trait Notifier: Send + Sync {
    fn notify(&self, notification: &LocalNotification) -> Result<(), String>;

    fn notify_run_finished(&self, run: &RunFinished) -> Result<(), String> {
        self.notify(&run.notification())
    }

    fn notify_secret_needed(&self, needed: &SecretNeeded) -> Result<(), String> {
        self.notify(&needed.notification())
    }
}

/// Records notifications for tests.
#[derive(Default)]
pub struct MemoryNotifier {
    sent: Mutex<Vec<LocalNotification>>,
}

impl MemoryNotifier {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn sent(&self) -> Vec<LocalNotification> {
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl Notifier for MemoryNotifier {
    fn notify(&self, notification: &LocalNotification) -> Result<(), String> {
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(notification.clone());
        Ok(())
    }
}

/// App-state transitions the host emits to the shell and view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LifecycleEvent {
    Foreground,
    Background,
    Resume,
    Network { online: bool },
    DeepLink { url: String },
}

pub type LifecycleHandler = Arc<dyn Fn(LifecycleEvent) + Send + Sync>;

/// Delivers app-state transitions to the shell's current listener.
pub trait Lifecycle: Send + Sync {
    fn listen(&self, handler: LifecycleHandler);
}

/// In-memory lifecycle source for tests.
#[derive(Default)]
pub struct MemoryLifecycle {
    handler: Mutex<Option<LifecycleHandler>>,
}

impl MemoryLifecycle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn emit(&self, event: LifecycleEvent) -> bool {
        let handler = self
            .handler
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        match handler {
            Some(handler) => {
                handler(event);
                true
            }
            None => false,
        }
    }
}

impl Lifecycle for MemoryLifecycle {
    fn listen(&self, handler: LifecycleHandler) {
        *self
            .handler
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(handler);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_token_is_shared_between_clones() {
        let token = CancelToken::new();
        let clone = token.clone();
        assert!(!token.is_cancelled());
        clone.cancel();
        assert!(token.is_cancelled());
    }

    #[test]
    fn bytes_upload_source_reports_metadata_and_streams_bytes() {
        let source = Box::new(BytesUploadSource::new("notes.txt", "text/plain", b"hello"));
        assert_eq!(source.name(), "notes.txt");
        assert_eq!(source.mime(), "text/plain");
        assert_eq!(source.size(), Some(5));
        let mut reader = source.into_reader().expect("reader");
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).expect("read");
        assert_eq!(bytes, b"hello");
    }

    #[test]
    fn upload_size_check_uses_the_attachment_limit() {
        assert_eq!(check_upload_size(None), Ok(()));
        assert_eq!(check_upload_size(Some(MAX_ATTACHMENT_BYTES)), Ok(()));
        assert_eq!(
            check_upload_size(Some(MAX_ATTACHMENT_BYTES + 1)),
            Err(ATTACHMENT_TOO_LARGE.to_string())
        );
    }

    #[test]
    fn memory_file_picker_returns_files_cancels_and_errors_in_order() {
        let picker = MemoryFilePicker::new();
        picker.push_file(Box::new(BytesUploadSource::new(
            "a.txt",
            "text/plain",
            b"a",
        )));
        picker.push_cancel();
        picker.push_error("photo library is unavailable");

        let picked = picker.pick_file().expect("pick").expect("file");
        assert_eq!(picked.name(), "a.txt");
        assert!(picker.pick_file().expect("cancel").is_none());
        match picker.pick_file() {
            Err(message) => assert_eq!(message, "photo library is unavailable"),
            Ok(_) => panic!("expected picker error"),
        }
        assert!(picker.pick_file().expect("empty picker").is_none());
    }

    #[test]
    fn bundle_sink_reports_share_sheet_and_save_destinations() {
        let share = MemoryBundleSink::share_sheet();
        assert_eq!(share.destination(), BundleDestination::ShareSheet);
        assert_eq!(
            share
                .deliver("acornd-support.tar.gz", b"tar")
                .expect("share"),
            BundleReceipt::Shared
        );
        assert_eq!(
            share.delivered(),
            vec![("acornd-support.tar.gz".to_string(), b"tar".to_vec())]
        );

        let save = MemoryBundleSink::save_to("/saved/acornd-support.tar.gz");
        assert_eq!(save.destination(), BundleDestination::SaveToFile);
        assert_eq!(
            save.deliver("acornd-support.tar.gz", b"tar").expect("save"),
            BundleReceipt::Saved {
                path: "/saved/acornd-support.tar.gz".to_string()
            }
        );
    }

    #[test]
    fn run_finished_builds_notification_from_real_fields() {
        let run = RunFinished {
            workspace: "team room".to_string(),
            conversation: "c7".to_string(),
            session_title: "Deploy the gateway".to_string(),
            outcome: RunOutcome::Finished,
            duration_seconds: Some(182),
        };
        assert_eq!(
            run.notification(),
            LocalNotification {
                title: "Run finished".to_string(),
                body: "Deploy the gateway — 3m 02s".to_string(),
            }
        );

        let failed = RunFinished {
            outcome: RunOutcome::Failed,
            session_title: String::new(),
            duration_seconds: None,
            ..run.clone()
        };
        assert_eq!(
            failed.notification(),
            LocalNotification {
                title: "Run failed".to_string(),
                body: "team room".to_string(),
            }
        );

        let notifier = MemoryNotifier::new();
        notifier.notify_run_finished(&run).expect("notify");
        assert_eq!(notifier.sent(), vec![run.notification()]);
    }

    #[test]
    fn secret_needed_names_only_the_conversation_or_workspace() {
        let needed = SecretNeeded {
            workspace: "team room".to_string(),
            conversation: "c7".to_string(),
            session_title: "Deploy the gateway".to_string(),
        };
        assert_eq!(
            needed.notification(),
            LocalNotification {
                title: "Needs a secret".to_string(),
                body: "Deploy the gateway".to_string(),
            }
        );
        let untitled = SecretNeeded {
            session_title: "  ".to_string(),
            ..needed.clone()
        };
        assert_eq!(untitled.notification().body, "team room");

        let notifier = MemoryNotifier::new();
        notifier.notify_secret_needed(&needed).expect("notify");
        assert_eq!(notifier.sent(), vec![needed.notification()]);
    }

    #[test]
    fn lifecycle_events_serialize_with_the_view_contract() {
        let cases = [
            (LifecycleEvent::Foreground, r#"{"kind":"foreground"}"#),
            (LifecycleEvent::Background, r#"{"kind":"background"}"#),
            (LifecycleEvent::Resume, r#"{"kind":"resume"}"#),
            (
                LifecycleEvent::Network { online: false },
                r#"{"kind":"network","online":false}"#,
            ),
            (
                LifecycleEvent::DeepLink {
                    url: "acornd://c/team/7".to_string(),
                },
                r#"{"kind":"deep-link","url":"acornd://c/team/7"}"#,
            ),
        ];
        for (event, json) in cases {
            assert_eq!(serde_json::to_string(&event).unwrap(), json);
        }
    }

    #[test]
    fn memory_lifecycle_delivers_events_to_the_current_listener() {
        let lifecycle = MemoryLifecycle::new();
        assert!(!lifecycle.emit(LifecycleEvent::Foreground));

        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        lifecycle.listen(Arc::new(move |event| {
            sink.lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(event);
        }));
        assert!(lifecycle.emit(LifecycleEvent::Background));
        assert!(lifecycle.emit(LifecycleEvent::Resume));
        assert_eq!(
            *seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
            vec![LifecycleEvent::Background, LifecycleEvent::Resume]
        );
    }
}
