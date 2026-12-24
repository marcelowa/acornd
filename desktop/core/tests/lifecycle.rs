use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use acornd_core::gateway::Client;
use acornd_core::lifecycle::{LifecycleRuntime, LifecycleStream};
use acornd_core::native::{Lifecycle, LifecycleEvent, MemoryLifecycle};

struct HoldingGateway {
    address: String,
    stop: Arc<AtomicBool>,
    connections: Arc<AtomicUsize>,
    open_connections: Arc<AtomicUsize>,
    targets: Arc<Mutex<Vec<String>>>,
    accept: Option<JoinHandle<()>>,
    workers: Arc<Mutex<Vec<JoinHandle<()>>>>,
}

impl HoldingGateway {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind holding gateway");
        listener
            .set_nonblocking(true)
            .expect("nonblocking listener");
        let address = format!("http://{}", listener.local_addr().expect("address"));
        let stop = Arc::new(AtomicBool::new(false));
        let connections = Arc::new(AtomicUsize::new(0));
        let open_connections = Arc::new(AtomicUsize::new(0));
        let targets = Arc::new(Mutex::new(Vec::new()));
        let workers = Arc::new(Mutex::new(Vec::new()));

        let accept_stop = stop.clone();
        let accept_connections = connections.clone();
        let accept_open = open_connections.clone();
        let accept_targets = targets.clone();
        let accept_workers = workers.clone();
        let accept = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let worker_stop = accept_stop.clone();
                        let worker_connections = accept_connections.clone();
                        let worker_open = accept_open.clone();
                        let worker_targets = accept_targets.clone();
                        let worker = thread::spawn(move || {
                            if !read_request(&mut stream, &worker_targets) {
                                return;
                            }
                            worker_connections.fetch_add(1, Ordering::SeqCst);
                            worker_open.fetch_add(1, Ordering::SeqCst);
                            stream_events(&mut stream, &worker_stop);
                            worker_open.fetch_sub(1, Ordering::SeqCst);
                        });
                        accept_workers
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .push(worker);
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            address,
            stop,
            connections,
            open_connections,
            targets,
            accept: Some(accept),
            workers,
        }
    }

    fn connections(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }

    fn open_connections(&self) -> usize {
        self.open_connections.load(Ordering::SeqCst)
    }

    fn targets(&self) -> Vec<String> {
        self.targets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl Drop for HoldingGateway {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(accept) = self.accept.take() {
            let _ = accept.join();
        }
        let workers: Vec<JoinHandle<()>> = self
            .workers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .drain(..)
            .collect();
        for worker in workers {
            let _ = worker.join();
        }
    }
}

fn read_request(stream: &mut TcpStream, targets: &Mutex<Vec<String>>) -> bool {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return false,
            Ok(count) => {
                buffer.extend_from_slice(&chunk[..count]);
                if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buffer[..index]);
                    let target = head
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("")
                        .to_string();
                    targets
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .push(target);
                    return true;
                }
            }
            Err(_) => return false,
        }
    }
}

fn stream_events(stream: &mut TcpStream, stop: &AtomicBool) {
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
    if stream.write_all(head.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }
    let mut at = 1u64;
    while !stop.load(Ordering::SeqCst) {
        let frame = format!("event: ping\ndata: {{\"at\":{at}}}\n\n");
        if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
            break;
        }
        at += 1;
        thread::sleep(Duration::from_millis(10));
    }
}

fn wait_until(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while !condition() {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for stream state"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn lifecycle_runtime_reports_first_foreground_background_and_resume() {
    let runtime = Arc::new(LifecycleRuntime::new());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    runtime.listen(Arc::new(move |event| {
        sink.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(event);
    }));

    runtime.foreground();
    runtime.foreground();
    runtime.background();
    runtime.background();
    runtime.foreground();
    runtime.foreground();
    runtime.network(false);
    runtime.network(true);
    runtime.deep_link("acornd://c/team/7");

    assert_eq!(
        *seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
        vec![
            LifecycleEvent::Foreground,
            LifecycleEvent::Background,
            LifecycleEvent::Resume,
            LifecycleEvent::Network { online: false },
            LifecycleEvent::Network { online: true },
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/7".to_string(),
            },
        ]
    );
}

#[test]
fn stream_restarts_on_foreground_and_resume_events() {
    let gateway = HoldingGateway::start();
    let client = Client::with_cookie(&gateway.address, "secret-token");
    let lifecycle = Arc::new(MemoryLifecycle::new());
    let stream = LifecycleStream::new(&client, lifecycle.clone());

    stream
        .open("personal", "7", true)
        .expect("open first stream");
    wait_until(|| gateway.connections() == 1 && gateway.open_connections() == 1);

    assert!(lifecycle.emit(LifecycleEvent::Background));
    wait_until(|| gateway.open_connections() == 0);
    assert!(lifecycle.emit(LifecycleEvent::Foreground));
    wait_until(|| gateway.connections() == 2 && gateway.open_connections() == 1);
    let foreground = stream.control().expect("foreground control");
    assert!(!foreground.is_stopped());

    assert!(lifecycle.emit(LifecycleEvent::Background));
    wait_until(|| gateway.open_connections() == 0);
    assert!(lifecycle.emit(LifecycleEvent::Resume));
    wait_until(|| gateway.connections() == 3 && gateway.open_connections() == 1);
    let resume = stream.control().expect("resume control");
    assert!(!resume.is_stopped());

    stream.stop();
    wait_until(|| gateway.open_connections() == 0);
}

#[test]
fn stream_stops_on_background_and_reconnects_on_resume() {
    let gateway = HoldingGateway::start();
    let client = Client::with_cookie(&gateway.address, "secret-token");
    let lifecycle = Arc::new(LifecycleRuntime::new());
    let stream = LifecycleStream::new(&client, lifecycle.clone());

    lifecycle.foreground();
    stream
        .open("personal", "7", true)
        .expect("open first stream");
    wait_until(|| gateway.connections() == 1 && gateway.open_connections() == 1);
    let first = stream.control().expect("first control");
    assert!(!first.is_stopped());

    lifecycle.background();
    assert!(first.is_stopped());
    assert!(stream.control().is_none());
    wait_until(|| gateway.open_connections() == 0);
    assert_eq!(gateway.connections(), 1);

    lifecycle.foreground();
    wait_until(|| gateway.connections() == 2 && gateway.open_connections() == 1);
    let second = stream.control().expect("second control");
    assert!(!second.is_stopped());
    let path = "/api/workspaces/personal/stream?conversation=7&pages=1".to_string();
    assert_eq!(gateway.targets(), vec![path.clone(), path]);

    stream.stop();
    assert!(second.is_stopped());
    assert!(stream.control().is_none());
    wait_until(|| gateway.open_connections() == 0);
}

#[test]
fn background_leaves_no_stream_or_polling_after_lifecycle_events() {
    let gateway = HoldingGateway::start();
    let client = Client::with_cookie(&gateway.address, "secret-token");
    let lifecycle = Arc::new(LifecycleRuntime::new());
    let stream = LifecycleStream::new(&client, lifecycle.clone());

    lifecycle.foreground();
    stream.open("personal", "7", true).expect("open stream");
    wait_until(|| gateway.open_connections() == 1);
    let first = stream.control().expect("first control");

    lifecycle.background();
    wait_until(|| gateway.open_connections() == 0);
    assert!(first.is_stopped());
    assert!(stream.control().is_none());

    lifecycle.deep_link("acornd://c/team/7");
    lifecycle.network(false);
    lifecycle.network(true);
    assert_eq!(gateway.connections(), 1);
    assert!(stream.control().is_none());
    assert_eq!(gateway.open_connections(), 0);

    lifecycle.foreground();
    wait_until(|| gateway.connections() == 2 && gateway.open_connections() == 1);
    let second = stream.control().expect("second control");
    assert!(!second.is_stopped());
    lifecycle.network(true);
    assert_eq!(gateway.connections(), 2);

    stream.stop();
    wait_until(|| gateway.open_connections() == 0);
}

#[test]
fn network_loss_stops_stream_and_online_reconnects() {
    let gateway = HoldingGateway::start();
    let client = Client::with_cookie(&gateway.address, "secret-token");
    let lifecycle = Arc::new(LifecycleRuntime::new());
    let stream = LifecycleStream::new(&client, lifecycle.clone());

    lifecycle.foreground();
    stream.open("team", "9", false).expect("open stream");
    wait_until(|| gateway.connections() == 1 && gateway.open_connections() == 1);
    let first = stream.control().expect("first control");

    lifecycle.network(false);
    assert!(first.is_stopped());
    assert!(stream.control().is_none());
    wait_until(|| gateway.open_connections() == 0);

    lifecycle.background();
    lifecycle.foreground();
    assert_eq!(gateway.connections(), 1);
    assert!(stream.control().is_none());

    lifecycle.network(true);
    wait_until(|| gateway.connections() == 2 && gateway.open_connections() == 1);
    let second = stream.control().expect("second control");
    assert!(!second.is_stopped());
    lifecycle.network(true);
    assert_eq!(gateway.connections(), 2);

    lifecycle.network(false);
    assert!(second.is_stopped());
    assert!(stream.control().is_none());
    wait_until(|| gateway.open_connections() == 0);

    stream.stop();
    let path = "/api/workspaces/team/stream?conversation=9".to_string();
    assert_eq!(gateway.targets(), vec![path.clone(), path]);
}

#[test]
fn deep_links_are_held_until_the_lifecycle_listener_registers() {
    let runtime = LifecycleRuntime::new();
    runtime.deep_link("acornd://c/team/7");
    runtime.deep_link("acornd://c/team/8");

    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    runtime.listen(Arc::new(move |event| {
        sink.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(event);
    }));

    assert_eq!(
        *seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
        vec![
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/7".to_string(),
            },
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/8".to_string(),
            },
        ]
    );

    runtime.deep_link("acornd://c/team/9");
    assert_eq!(
        *seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
        vec![
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/7".to_string(),
            },
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/8".to_string(),
            },
            LifecycleEvent::DeepLink {
                url: "acornd://c/team/9".to_string(),
            },
        ]
    );
}

#[test]
fn a_registered_lifecycle_listener_replaces_the_handler_without_replaying_old_links() {
    let runtime = LifecycleRuntime::new();
    runtime.deep_link("acornd://c/team/7");

    let first = Arc::new(Mutex::new(Vec::new()));
    let first_sink = first.clone();
    runtime.listen(Arc::new(move |event| {
        first_sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(event);
    }));

    let second = Arc::new(Mutex::new(Vec::new()));
    let second_sink = second.clone();
    runtime.listen(Arc::new(move |event| {
        second_sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(event);
    }));

    runtime.deep_link("acornd://c/team/8");
    assert_eq!(
        *first
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        vec![LifecycleEvent::DeepLink {
            url: "acornd://c/team/7".to_string(),
        }]
    );
    assert_eq!(
        *second
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        vec![LifecycleEvent::DeepLink {
            url: "acornd://c/team/8".to_string(),
        }]
    );
}
