//! Native mobile bridge: hardware back, back edge gesture, and network reachability.
//! Android uses the Tauri JNI plugin bridge to a small Kotlin plugin; iOS uses objc2 directly.
//! The shell re-emits `back` for the view and feeds reachability into core's lifecycle runtime.

use std::sync::Arc;

use acornd_core::mobile::{cold_start_navigation, MobileGatewayStore, MOBILE_GATEWAY_FILE};

#[cfg(target_os = "android")]
use serde::Serialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Manager;

use crate::mobile_lifecycle::MobileLifecycle;

/// Buffer `lifecycle-event` deliveries until the view's own listener is registered. The view
/// calls `subscribe_lifecycle` before it listens, so a cold-start deep link flushed by that
/// command would otherwise be dropped before the listener exists.
const LIFECYCLE_BRIDGE_SCRIPT: &str = r#"
(function () {
  window.__ACORND_MOBILE_HOST__ = true;
  const internals = window.__TAURI_INTERNALS__;
  if (!internals || internals.__acorndLifecycleBridge) return;
  internals.__acorndLifecycleBridge = true;
  const EVENT = "lifecycle-event";
  // Fixed listener-map names from the pinned Tauri event plugin (listener.rs).
  const LISTENERS = "__internal_unstable_listeners_object_id__";
  const pending = [];
  let timer = null;

  function frontendListeners() {
    const root = window[LISTENERS];
    const entries = root && root[EVENT];
    if (!entries) return [];
    const found = [];
    for (const key of Object.keys(entries)) {
      const entry = entries[key];
      if (entry && entry.handlerId !== callbackId) found.push(entry);
    }
    return found;
  }

  function drain(entries) {
    if (pending.length === 0 || entries.length === 0) return;
    const queued = pending.splice(0);
    for (const event of queued) {
      for (const entry of entries) {
        try {
          internals.runCallback(entry.handlerId, event);
        } catch (_) {}
      }
    }
  }

  function stopPolling() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function onEvent(event) {
    const entries = frontendListeners();
    if (entries.length > 0) {
      drain(entries);
      stopPolling();
      return;
    }
    pending.push(event);
  }

  const callbackId = internals.transformCallback((event) => onEvent(event));
  internals.invoke("plugin:event|listen", {
    event: EVENT,
    target: { kind: "Any" },
    handler: callbackId
  }).catch(() => {});

  // The view subscribes to lifecycle before it registers its listener. Poll only during
  // that startup window to hand buffered events to the listener, then stop.
  let checks = 0;
  timer = setInterval(() => {
    checks += 1;
    const entries = frontendListeners();
    if (entries.length > 0) {
      drain(entries);
      stopPolling();
    } else if (checks >= 100) {
      stopPolling();
    }
  }, 20);
})();
"#;

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct RegisterListener {
    event: &'static str,
    handler: tauri::ipc::Channel,
}

/// Plugin wired into the mobile shell before windows are created.
pub fn plugin(lifecycle: Arc<MobileLifecycle>) -> TauriPlugin<tauri::Wry> {
    let lifecycle_for_setup = lifecycle.clone();
    let lifecycle_for_webview = lifecycle;

    Builder::new("acornd-mobile-native")
        .js_init_script(LIFECYCLE_BRIDGE_SCRIPT)
        .on_page_load(move |webview, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            // Cold start loads the bundled asset page first. Navigating from the setup hook races
            // with that initial load on Android and the bundle overwrites it, so wait until the
            // asset document has finished. Replace the history entry so Back from the gateway
            // exits instead of returning to the bundle and being redirected again.
            let Ok(config_dir) = webview.app_handle().path().app_config_dir() else {
                return;
            };
            let saved = match MobileGatewayStore::new(config_dir.join(MOBILE_GATEWAY_FILE)).load() {
                Ok(origin) => origin,
                Err(error) => {
                    eprintln!("acornd: {error}");
                    None
                }
            };
            let Some(target) = cold_start_navigation(payload.url().as_str(), saved.as_deref())
            else {
                return;
            };
            let Ok(quoted) = serde_json::to_string(&target) else {
                return;
            };
            let script = format!("window.location.replace({quoted})");
            if let Err(error) = webview.eval(&script) {
                eprintln!("acornd: gateway address: {error}");
            }
        })
        .setup(move |app, api| {
            #[cfg(target_os = "android")]
            android::start(app, api, lifecycle_for_setup)?;
            #[cfg(target_os = "ios")]
            {
                let _ = (app, api);
                ios::start_network(lifecycle_for_setup)?;
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let _ = (app, api, lifecycle_for_setup);
            Ok(())
        })
        .on_webview_ready(move |webview| {
            #[cfg(target_os = "ios")]
            {
                let _ = &lifecycle_for_webview;
                ios::install_back_gesture(&webview);
            }
            #[cfg(not(target_os = "ios"))]
            let _ = (&lifecycle_for_webview, webview);
        })
        .build()
}

#[cfg(target_os = "android")]
mod android {
    use super::*;

    use tauri::ipc::{Channel as IpcChannel, InvokeResponseBody};
    use tauri::{AppHandle, Emitter};

    use crate::mobile_native::RegisterListener;

    pub(super) fn start(
        app: &AppHandle<tauri::Wry>,
        api: tauri::plugin::PluginApi<tauri::Wry, ()>,
        lifecycle: Arc<MobileLifecycle>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let handle = api.register_android_plugin("dev.acornd.console", "MobileHostPlugin")?;

        let back_app = app.clone();
        let back_channel = IpcChannel::new(move |_body| {
            let _ = back_app.emit("back", ());
            Ok(())
        });
        handle.run_mobile_plugin::<()>(
            "registerListener",
            RegisterListener {
                event: "back",
                handler: back_channel,
            },
        )?;

        let network_channel = IpcChannel::new(move |body| {
            if let InvokeResponseBody::Json(payload) = body {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&payload) {
                    if let Some(online) = value.get("online").and_then(serde_json::Value::as_bool) {
                        lifecycle.network(online);
                    }
                }
            }
            Ok(())
        });
        handle.run_mobile_plugin::<()>(
            "registerListener",
            RegisterListener {
                event: "network",
                handler: network_channel,
            },
        )?;
        Ok(())
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, sel, ClassType, MainThreadMarker, MainThreadOnly};
    use objc2_ui_kit::{
        UIGestureRecognizer, UIGestureRecognizerState, UIRectEdge,
        UIScreenEdgePanGestureRecognizer, UIView,
    };
    use tauri::{AppHandle, Emitter, Manager, Webview};

    use super::*;

    #[link(name = "Network", kind = "framework")]
    extern "C" {}

    // dispatch_get_main_queue is an inline header function on Apple SDKs; the
    // exported object behind it is _dispatch_main_q, which is what dispatch2 uses.
    extern "C" {
        static _dispatch_main_q: u8;
    }

    pub(super) fn start_network(
        lifecycle: Arc<MobileLifecycle>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let Some(monitor_class) = AnyClass::get(c"NWPathMonitor") else {
            return Err("network monitor: NWPathMonitor is unavailable".into());
        };
        let monitor: Retained<AnyObject> = unsafe { msg_send![monitor_class, new] };
        let block = RcBlock::new(move |path: *mut AnyObject| {
            if path.is_null() {
                return;
            }
            let status: isize = unsafe { msg_send![path, status] };
            // NWPathStatus.satisfied is 1; only a satisfied path is reported online.
            lifecycle.network(status == 1);
        });
        let queue = unsafe {
            std::ptr::addr_of!(_dispatch_main_q)
                .cast_mut()
                .cast::<c_void>()
        };
        let _: () = unsafe { msg_send![&*monitor, setPathUpdateHandler: &*block] };
        let _: () = unsafe { msg_send![&*monitor, startWithQueue: queue] };
        // The monitor and its handler live for the app lifetime.
        std::mem::forget(monitor);
        std::mem::forget(block);
        Ok(())
    }

    static BACK_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    objc2::define_class!(
        #[unsafe(super(objc2::runtime::NSObject))]
        #[name = "AcorndBackGestureTarget"]
        struct BackGestureTarget;

        impl BackGestureTarget {
            #[unsafe(method(handleEdgePan:))]
            fn handle_edge_pan(&self, recognizer: &UIGestureRecognizer) {
                if recognizer.state() != UIGestureRecognizerState::Ended {
                    return;
                }
                if let Some(handle) = BACK_HANDLE.get() {
                    let _ = handle.emit("back", ());
                }
            }
        }
    );

    pub(super) fn install_back_gesture(webview: &Webview<tauri::Wry>) {
        let _ = BACK_HANDLE.set(webview.app_handle().clone());
        let _ = webview.with_webview(|platform| {
            let view = platform.inner() as *mut UIView;
            if view.is_null() {
                return;
            }
            unsafe { install_gesture(view) };
        });
    }

    unsafe fn install_gesture(view: *mut UIView) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let target: Retained<BackGestureTarget> =
            unsafe { msg_send![BackGestureTarget::class(), new] };
        let target_object: &AnyObject = &target;
        let recognizer = UIScreenEdgePanGestureRecognizer::initWithTarget_action(
            UIScreenEdgePanGestureRecognizer::alloc(mtm),
            Some(target_object),
            Some(sel!(handleEdgePan:)),
        );
        recognizer.setEdges(UIRectEdge::Left);
        let view = unsafe { &*view };
        view.addGestureRecognizer(&recognizer);
        // The recognizer retains its target through the view; leak the target so the weak
        // target-action link cannot outlive it.
        std::mem::forget(target);
    }
}
