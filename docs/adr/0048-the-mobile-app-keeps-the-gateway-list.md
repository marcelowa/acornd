# ADR 0048 — The mobile app keeps the gateway list

Status: accepted
Date: 2026-12-30

## Context

The mobile app saved one gateway origin (ADR 0043). The view on a phone is served by that gateway,
so its Gateways screen could only show itself. **Connect gateway…** there overwrote the saved
address, so a person with two gateways lost one, and saved an address before anything answered at
it.

A list has to live somewhere every gateway page can reach, or somewhere only the app can read.
The mobile capability lets any https origin call its commands, so a list the page can read is a
list every gateway the person opens can read.

## Decision

1. **The app keeps the list.** `mobile-gateway.json` holds each gateway's origin and optional name
   and the active origin. It still holds no token or cookie. The single-origin file reads as a list
   of one.
2. **The bundled page draws it.** Listing, switching, renaming, moving, connecting and forgetting
   happen on the page shipped inside the app, and only a local capability can read or change the
   list. A new address is probed (ADR 0046) before it is saved.
3. **A gateway page learns only its own name.** It may ask for the active gateway's name and ask
   the app to show the list. It may still save and open an address, which is what a gateway from
   before this decision does from its own screen.
4. **The remote capability names https on any port** (`https://*:*`). `https://*` matches port 443
   only, so a saved gateway on another port could call nothing from its page, and so could not
   reach the list.

## Consequences

- One gateway cannot find out which other gateways a phone knows.
- The list looks and works the same whatever version each gateway runs.
- A gateway's sign-in page offers the list too. A gateway from before this decision does not, so a
  person signed out of it has to sign in there first.
- The full flow needs a new app and an updated gateway. An older app keeps its one address, and the
  gateway page keeps its own Gateways screen there. An older gateway on a new app adds to the list
  instead of replacing it, but its screen still shows only itself.
- Forgetting a gateway removes it from the list. It does not sign the webview out of it.
