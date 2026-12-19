//! Lifecycle state shared by the mobile shell and the stream controller that follows it.
//!
//! Platform adapters report active/background callbacks as `LifecycleEvent`s. The runtime keeps
//! the first active callback as `Foreground`, later ones after a background as `Resume`. Deep
//! links that arrive before the view subscribes are held until a listener registers. The stream
//! controller stops a workspace stream while backgrounded or offline and reconnects it when the
//! app is active and online again; no timer or background polling exists.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::gateway::{Client, GatewayError, StreamControl, StreamHandle};
use crate::native::{Lifecycle, LifecycleEvent, LifecycleHandler};

#[derive(Default)]
struct LifecycleState {
    handler: Option<LifecycleHandler>,
    pending_deep_links: VecDeque<String>,
}

/// Turns platform active/background callbacks into the core lifecycle events. The first active
/// callback is `Foreground`; after a background it is `Resume`. A deep link that arrives before
/// the view listens is kept and delivered when `listen` registers the handler, so a cold-start
/// launch URL is not lost.
#[derive(Default)]
pub struct LifecycleRuntime {
    state: Mutex<LifecycleState>,
    backgrounded: AtomicBool,
    started: AtomicBool,
}

impl LifecycleRuntime {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, LifecycleState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn emit(&self, event: LifecycleEvent) {
        let handler = self.lock().handler.clone();
        if let Some(handler) = handler {
            handler(event);
        }
    }

    pub fn background(&self) {
        if !self.backgrounded.swap(true, Ordering::SeqCst) {
            self.emit(LifecycleEvent::Background);
        }
    }

    pub fn foreground(&self) {
        if self.backgrounded.swap(false, Ordering::SeqCst) {
            self.emit(LifecycleEvent::Resume);
        } else if !self.started.swap(true, Ordering::SeqCst) {
            self.emit(LifecycleEvent::Foreground);
        }
    }

    pub fn deep_link(&self, url: impl Into<String>) {
        let url = url.into();
        let handler = {
            let mut state = self.lock();
            if state.handler.is_some() {
                state.handler.clone()
            } else {
                state.pending_deep_links.push_back(url.clone());
                None
            }
        };
        if let Some(handler) = handler {
            handler(LifecycleEvent::DeepLink { url });
        }
    }

    pub fn network(&self, online: bool) {
        self.emit(LifecycleEvent::Network { online });
    }
}

impl Lifecycle for LifecycleRuntime {
    fn listen(&self, handler: LifecycleHandler) {
        let pending = {
            let mut state = self.lock();
            state.handler = Some(handler.clone());
            std::mem::take(&mut state.pending_deep_links)
        };
        for url in pending {
            handler(LifecycleEvent::DeepLink { url });
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct StreamTarget {
    workspace: String,
    conversation: String,
    lazy: bool,
}

struct StreamState {
    target: Option<StreamTarget>,
    active: Option<StreamHandle>,
    backgrounded: bool,
    online: bool,
}

struct Inner {
    client: Client,
    state: Mutex<StreamState>,
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, StreamState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn reconcile(&self) -> Result<(), GatewayError> {
        let target = {
            let mut state = self.lock();
            let should_run = state.target.is_some() && !state.backgrounded && state.online;
            if !should_run {
                stop_active(&mut state);
                return Ok(());
            }
            if state.active.is_some() {
                return Ok(());
            }
            state.target.clone().expect("target checked above")
        };
        match self
            .client
            .open_stream(&target.workspace, &target.conversation, target.lazy)
        {
            Ok(handle) => {
                let mut state = self.lock();
                let still_wanted =
                    state.target.as_ref() == Some(&target) && !state.backgrounded && state.online;
                if still_wanted && state.active.is_none() {
                    state.active = Some(handle);
                } else {
                    handle.stop();
                }
                Ok(())
            }
            Err(error) => Err(error),
        }
    }
}

fn stop_active(state: &mut StreamState) {
    if let Some(handle) = state.active.take() {
        handle.stop();
    }
}

fn handle_event(inner: &Inner, event: LifecycleEvent) {
    match event {
        LifecycleEvent::Background => {
            let mut state = inner.lock();
            state.backgrounded = true;
            stop_active(&mut state);
        }
        LifecycleEvent::Foreground | LifecycleEvent::Resume => {
            {
                let mut state = inner.lock();
                state.backgrounded = false;
            }
            // There is no caller to return a listener failure to; the next lifecycle or open
            // retries the connection.
            let _ = inner.reconcile();
        }
        LifecycleEvent::Network { online } => {
            {
                let mut state = inner.lock();
                state.online = online;
                if !online {
                    stop_active(&mut state);
                }
            }
            if online {
                let _ = inner.reconcile();
            }
        }
        LifecycleEvent::DeepLink { .. } => {}
    }
}

/// A workspace stream that follows lifecycle events: background and network loss stop the
/// active stream, while foreground/resume and network return reconnect it. It holds no timer,
/// so no background stream or polling remains while stopped.
#[derive(Clone)]
pub struct LifecycleStream {
    inner: Arc<Inner>,
}

impl LifecycleStream {
    pub fn new(client: &Client, lifecycle: Arc<dyn Lifecycle>) -> Self {
        let inner = Arc::new(Inner {
            client: client.clone(),
            state: Mutex::new(StreamState {
                target: None,
                active: None,
                backgrounded: false,
                online: true,
            }),
        });
        let watched = inner.clone();
        lifecycle.listen(Arc::new(move |event| handle_event(&watched, event)));
        Self { inner }
    }

    /// Open the workspace stream now when the app is active and online; otherwise remember the
    /// target so the next foreground/resume or network return opens it.
    pub fn open(
        &self,
        workspace: &str,
        conversation: &str,
        lazy: bool,
    ) -> Result<(), GatewayError> {
        {
            let mut state = self.inner.lock();
            state.target = Some(StreamTarget {
                workspace: workspace.to_string(),
                conversation: conversation.to_string(),
                lazy,
            });
            stop_active(&mut state);
        }
        self.inner.reconcile()
    }

    /// Stop the stream and forget its target, so a later foreground does not reconnect.
    pub fn stop(&self) {
        let mut state = self.inner.lock();
        state.target = None;
        stop_active(&mut state);
    }

    /// Cancel handle for the active stream, if one is open.
    pub fn control(&self) -> Option<StreamControl> {
        self.inner
            .lock()
            .active
            .as_ref()
            .map(|handle| handle.control())
    }
}
