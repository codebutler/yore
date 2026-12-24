# Surf

Surf is the browser for the **YoreNet** web — pages other people publish
from their own machines, local files, and the wider web. A full browser engine
draws every page. Where Yore itself runs in a browser, that engine installs on
first use; the Linux app uses the system's.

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
  History starts closed. Use **Panels** at the right end of the status bar to
  show, hide, or reset panels. You can also dock, pin, or float them.

## Tabs

Each page is a tab. The address bar, the arrows and the window title follow
the tab in front.

- A page that wants to open an app, or to send a form to another site as you, asks
  first. After **Cancel** that site cannot ask again for five minutes.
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
- Choose **Tabs on Left** (from the menu under the window title, or a tab's
  right-click menu) to move the tab strip to the left edge of the page area.
- Keys (in an installed Yore app — a browser tab keeps these for itself):
  `Ctrl`+`T` new tab, `Ctrl`+`W` close tab, `Ctrl`+`N` new window,
  `Ctrl`+`Tab` / `Ctrl`+`Shift`+`Tab` next and previous tab.

## Page source

**View Source** (`Ctrl`+`U`, or from the menu under the window title) opens
the page's source in a new tab beside it: the text exactly as the server sent
it, before any script ran, with line numbers and syntax colouring. You can
select, search (`Ctrl`+`F`) and copy it, but not edit it.

The source tab's address is `view-source:` followed by the page's address. Type
one into the address bar to see any address's source. For a web page that is
not already open, the server may not let Surf fetch the source directly. If
so, open the page and choose View Source.

## Markdown & HTML

`.md` files are rendered as formatted documents; `.html` files are shown as
written. JavaScript runs in the page on published YoreNet pages, local files,
and internet pages. YoreNet Wren scripts run on the publisher. Form controls
follow your theme and accent.

## Scripting

Surf exposes navigation verbs (`open`, `back`, `forward`, `reload`,
`currentUrl`) — see the [Scripting Reference](help://scripting-ref).

## Web pages can't be shown safely (Linux)

Surf keeps each web page in a sandbox: a page that breaks out of its program
still cannot reach your files. The system has to allow programs to make one
(*unprivileged user namespaces*). Where it does not, Surf shows no pages.

An administrator can allow it in Terminal. Which line helps depends on the
system; one that says "No such file or directory" is not for yours:

```sh
sudo sysctl kernel.unprivileged_userns_clone=1
sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0
sudo sysctl user.max_user_namespaces=15000
```

It lasts until the computer restarts. To keep it, put the same line, without
`sudo sysctl`, into a file in `/etc/sysctl.d/`. Every program can then make
sandboxes, which some administrators do not want.

## Videos and sounds can't play (Linux)

Surf plays them with a package that is missing on this computer. Install it in
Terminal, then close Surf and open it again:

```sh
sudo pacman -S gst-plugins-good
```
