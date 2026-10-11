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
- `google.com` — a web domain defaults to `https://google.com`.
- A bare server name — Surf treats it as `yore://<name>/`.

YoreNet addresses show the friendly hostname until you focus the address bar,
which reveals the full peer key for editing or copying. Desktop web shortcuts
open in Surf.

## Navigation

- The **back** and **forward** arrows walk your history.
- The **reload** button re-fetches the current page.
- The **Bookmarks** panel lists saved links, My Site, and discovered servers.
  Use its `+` button to save the current page. Right-click a row to add any
  address, or right-click a saved link to edit or remove it. The **History** panel lists
  the front tab's visited pages; select an entry to return to it.
  History starts closed. Use **Panels** at the right end of the status bar or
  **View** in the window menu to show, hide, or reset panels. You can also dock,
  pin, or float them.

## Tabs

Each page is a tab. The address bar, the arrows and the window title follow
the tab in front.

- `+` at the end of the tab strip opens a new tab. A link that asks for a new
  window opens a tab right after the current one, in the background.
- Links from other apps, files you open and `yore://` addresses open as a new
  tab in the frontmost Surf window. Starting Surf from the Start menu opens a
  new window.
- Drag a tab to reorder it, onto the edge of a page to show two pages side by
  side, into another Surf window to move it there, or onto the desktop to
  give it a window of its own. The page moves with it, history and all. A
  tab's right-click menu has the same moves.
- Closing a window's last tab closes the window.
- Keys (in an installed Yore app — a browser tab keeps these for itself):
  `Ctrl`+`T` new tab, `Ctrl`+`W` close tab, `Ctrl`+`N` new window,
  `Ctrl`+`Tab` / `Ctrl`+`Shift`+`Tab` next and previous tab.

## Markdown & HTML

`.md` files are rendered as formatted documents; `.html` files are shown as
written. Published YoreNet pages block client JavaScript; their Wren scripts
run on the publisher. Local and internet pages can run JavaScript inside
Gecko, isolated from the desktop. Form controls follow your theme and accent.

## Scripting

Surf exposes navigation verbs (`open`, `back`, `forward`, `reload`,
`currentUrl`) — see the [Scripting Reference](help://scripting-ref).
