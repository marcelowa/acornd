//! Local notification adapter behind core's `Notifier`.

use acornd_core::native::{LocalNotification, Notifier};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

pub struct TauriNotifier {
    app: AppHandle,
}

impl TauriNotifier {
    pub fn new(app: &AppHandle) -> Self {
        Self { app: app.clone() }
    }
}

impl Notifier for TauriNotifier {
    fn notify(&self, notification: &LocalNotification) -> Result<(), String> {
        self.app
            .notification()
            .builder()
            .title(notification.title.clone())
            .body(notification.body.clone())
            .show()
            .map_err(|error| error.to_string())
    }
}
