# Surf

Surf is the browser for the **YoreNet** web — pages other people publish
from their own machines, local files, and the wider web. All pages render in
Gecko (Firefox compiled to WebAssembly). The engine installs on first use.

## Addresses

Type an address into the bar at the top and press `Enter`:

- `yore://<name>/<path>` — a page published by a peer. The friendly host
  name resolves to that peer's key automatically.
- `file:///Home/…` — open a local file (for example a `.md` or `.html`
  document from your Documents folder).
- `https://example.com/` — a website on the internet. Enable the internet
  uplink in Settings → Network when prompted.
- A bare server name — Surf treats it as `yore://<name>/`.

## Navigation

- The **back** and **forward** arrows walk your history.
- The **reload** button re-fetches the current page.
- The sidebar lists peers whose sites you can browse; toggle it with the
  sidebar button.

## Markdown & HTML

`.md` files are rendered as formatted documents; `.html` files are shown as
written. Published YoreNet pages block client JavaScript; their Wren scripts
run on the publisher. Local and internet pages can run JavaScript inside
Gecko, isolated from the desktop. Form controls follow your theme and accent.

## Scripting

Surf exposes navigation verbs (`open`, `back`, `forward`, `reload`,
`currentUrl`) — see the [Scripting Reference](help://scripting-ref).
