# ADR 0043 — Mobile loads the gateway-served frontend in its webview

Status: accepted
Date: 2026-12-18

## Context

The Tauri mobile app needs the same view as desktop and web, and access through Cloudflare
Access when away from Tailscale. The Rust shell has a reqwest gateway client for desktop, but
Cloudflare Access login and the gateway session cookie belong to the browser.

## Decision

1. **One frontend over HTTP on mobile.** The Tauri webview loads the gateway-served web
   frontend at the gateway origin and uses the existing web bridge (same-origin fetch, cookies,
   SSE). Cloudflare Access login happens as a normal browser login in the webview. No cookie is
   copied into Rust.
2. **Native work stays in Tauri commands.** Secure storage, notifications, file picker/upload,
   and share/bundle save are Tauri commands behind `SecretStore` and the other platform adapters.
3. **No reqwest gateway client on mobile.** The Rust reqwest gateway client is not used by the
   mobile host.

## Consequences

- Mobile uses the gateway origin and cookie session, so Cloudflare Access and SSE work as on the
  web host.
- Rust does not store or forward the mobile session cookie.
- Native capabilities are the only Rust-facing mobile bridge additions.
