//! The shell's gateway client: HTTP for reads, SSE for the stream.
//!
//! The view layer never sees the install token or session cookie; this crate holds the
//! credential and sends it as a bearer header or the owner's session cookie. No UI types live
//! here, so the crate builds and tests without a window.

pub mod config;
pub mod credentials;
pub mod gateway;
pub mod lifecycle;
pub mod mobile;
pub mod native;
pub mod platform;
pub mod shell;

/// The spike build's label; the real app reads its version from the build.
pub const VERSION: &str = "0.1.0-spike";
