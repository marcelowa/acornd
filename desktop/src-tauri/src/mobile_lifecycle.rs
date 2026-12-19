//! Mobile lifecycle adapter behind core's `LifecycleRuntime`. Tauri's mobile window events
//! supply foreground, background and resume; `RunEvent::Opened` supplies deep links. The
//! network source plugs into the same `network` entry point when a platform reachability
//! monitor is attached.

pub use acornd_core::lifecycle::LifecycleRuntime as MobileLifecycle;
