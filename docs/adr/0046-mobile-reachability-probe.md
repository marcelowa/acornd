# ADR 0046 — Mobile reachability probe confirms with the public session route

Status: accepted
Date: 2026-12-26

## Context

ADR 0043 kept the Rust gateway client out of the mobile host so the webview owns the session
cookie. The bundled cold-start page still has to know whether the saved gateway origin answers
before it navigates the webview there. A browser `no-cors` fetch cannot read the status, so it
resolved for Cloudflare's 530 HTML error page as well as the real gateway, and navigation replaced
the whole app with the error page, losing Retry and Change gateway.

## Decision

The bundled mobile setup page may call the existing unauthenticated `probe_gateway` Tauri
command, under a local-only capability, when its no-cors probe returns an opaque response. The
command reads the public `GET /api/session` JSON; a proxy HTML page or a connection failure is
not that JSON and reports the gateway as down. It sends no cookie or token and stores nothing.
The gateway-served remote page still has no capability to call the Rust gateway client.

## Consequences

- The bundled page keeps its Retry and Change gateway controls when the saved gateway is down.
- The remote mobile view still uses only the browser bridge, cookies and native capability
  commands from ADR 0043.
- An old gateway needs no new route for the probe: it already has `/api/session`.
