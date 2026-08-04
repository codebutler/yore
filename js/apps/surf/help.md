# Surf

Surf is the browser for the **YoreNet** web — pages other people publish
from their own machines, plus local files.

## Addresses

Type an address into the bar at the top and press `Enter`:

- `yore://<name>/<path>` — a page published by a peer. The friendly host
  name resolves to that peer's key automatically.
- `file:///Home/…` — open a local file (for example a `.md` or `.html`
  document from your Documents folder).
- A bare server name — Surf treats it as `yore://<name>/`.

## Navigation

- The **back** and **forward** arrows walk your history.
- The **reload** button re-fetches the current page.
- The sidebar lists peers whose sites you can browse; toggle it with the
  sidebar button.

## Markdown & HTML

`.md` files are rendered as formatted documents; `.html` files are shown as
written. Pages run in a sandbox, so scripts on a page can't touch your
system.

## Scripting

Surf exposes navigation verbs (`open`, `back`, `forward`, `reload`,
`currentUrl`) — see the [Scripting Reference](help://scripting-ref).
