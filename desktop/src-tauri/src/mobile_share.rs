//! Mobile support-bundle delivery through the OS share sheet. Desktop keeps writing to
//! Downloads in `download_workspace_support`.

use std::path::{Path, PathBuf};

use acornd_core::native::{BundleDestination, BundleReceipt, SupportBundleSink};
use tauri::{AppHandle, Manager};

pub struct ShareSheetSink {
    app: AppHandle,
    directory: PathBuf,
}

impl ShareSheetSink {
    pub fn new(app: &AppHandle) -> Result<Self, String> {
        let directory = app
            .path()
            .app_cache_dir()
            .map_err(|error| format!("share sheet: {error}"))?;
        Ok(Self {
            app: app.clone(),
            directory,
        })
    }
}

impl SupportBundleSink for ShareSheetSink {
    fn destination(&self) -> BundleDestination {
        BundleDestination::ShareSheet
    }

    fn deliver(&self, filename: &str, bytes: &[u8]) -> Result<BundleReceipt, String> {
        std::fs::create_dir_all(&self.directory)
            .map_err(|error| format!("share sheet: {error}"))?;
        let path = self.directory.join(safe_filename(filename));
        std::fs::write(&path, bytes).map_err(|error| format!("share sheet: {error}"))?;
        share_file(&self.app, &path)?;
        Ok(BundleReceipt::Shared)
    }
}

fn safe_filename(filename: &str) -> String {
    let name = Path::new(filename)
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() || name == "." || name == ".." {
        "acornd-support.tar.gz".to_string()
    } else {
        name.to_string()
    }
}

fn share_file(app: &AppHandle, path: &Path) -> Result<(), String> {
    let path = path.to_path_buf();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = sender.send(share_on_main(&path));
    })
    .map_err(|error| format!("share sheet: {error}"))?;
    receiver
        .recv()
        .map_err(|_| "share sheet: no answer from the main thread".to_string())?
}

#[cfg(target_os = "android")]
fn share_on_main(path: &Path) -> Result<(), String> {
    crate::android_jni::share_file(path, "application/gzip")
}

#[cfg(target_os = "ios")]
fn share_on_main(path: &Path) -> Result<(), String> {
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use objc2_ui_kit::{UIActivityViewController, UIApplication, UIWindowScene};

    let mtm = MainThreadMarker::new()
        .ok_or_else(|| "share sheet: must present from the main thread".to_string())?;
    let path = path
        .to_str()
        .ok_or_else(|| "share sheet: path is not UTF-8".to_string())?;
    let application = UIApplication::sharedApplication(mtm);
    let window = {
        #[allow(deprecated)]
        let key = application.keyWindow();
        key.or_else(|| {
            application.connectedScenes().iter().find_map(|scene| {
                let scene = scene.downcast_ref::<UIWindowScene>()?;
                #[allow(deprecated)]
                scene.keyWindow().or_else(|| scene.windows().firstObject())
            })
        })
    }
    .ok_or_else(|| "share sheet: no main window".to_string())?;
    let root = window
        .rootViewController()
        .ok_or_else(|| "share sheet: no root view controller".to_string())?;
    let path = NSString::from_str(path);
    let url = NSURL::fileURLWithPath(&path);
    let item = url.into_super().into_super();
    let items = NSArray::from_retained_slice(&[item]);
    let controller = unsafe {
        UIActivityViewController::initWithActivityItems_applicationActivities(
            UIActivityViewController::alloc(mtm),
            &items,
            None,
        )
    };
    root.presentViewController_animated_completion(&controller, true, None);
    Ok(())
}
