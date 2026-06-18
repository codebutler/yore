# scripts/linux-demo

App-level **Playwright** harnesses that drive the Linux/Terminal app through
the pc desktop. They launch headless Chromium against the running app
(via `dev-server.py`), open the Linux/Terminal window through the app
registry, and exercise app-lifecycle and desktop-integration behaviour.

> **Engine-level** boot/exec/9P/multitty/wall harnesses (raw kernel boot,
> BusyBox smoke tests, the multi-tty model, exec, threads, resize, writes,
> probe, debug, applet-sweep) are now in the
> [**nix-wasm**](https://github.com/codebutler/nix-wasm) repo under
> `runtime/node/` and `runtime/web/`. The node CLI and the browser demo
> that used to live in `scripts/linux-demo/node-kernel/` moved there too.

## Harnesses

- **`close-crash.mjs`** — open the Linux/Terminal app, close it, verify no
  crash / unhandled rejection is thrown (regression for close-crash bug).

- **`ctl-e2e.mjs`** — end-to-end test for the `/Ctl` desktop-control bridge
  over 9P: `open`/`notify`/`clipboard` writes from inside Linux reach the
  real `js/clipboard.js` mirror.  
  > Note: this harness boots a standalone `ctlvfs.html` engine fixture (now
  > deleted from the repo). It needs to be ported to drive the desktop app
  > via the app registry before it can run again.

- **`survives-close.mjs`** — §13.1 lifecycle on the desktop: close the
  Linux/Terminal window → kernel survives in the tray → relaunch → Shut Down.

- **`shoot-newtab-menu.mjs`** — screenshot the Terminal's "New Tab" context
  menu (visual regression).

## Run

```sh
cd scripts/linux-demo
bun install                                   # playwright lib
bunx playwright install chromium              # if not already present
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun close-crash.mjs
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun survives-close.mjs
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun shoot-newtab-menu.mjs
```

The server (`python3 dev-server.py <port>`) must be running (or the
harness spawns it). Uses `?user=test` + `localStorage` seed to skip the
Log On panel; `?mocknet=1` to bypass the dial-up modal.
