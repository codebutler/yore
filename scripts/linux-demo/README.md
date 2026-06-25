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

## App-level Playwright harnesses

- **`close-crash.mjs`** — open the Linux/Terminal app, close it, verify no
  crash / unhandled rejection is thrown (regression for close-crash bug).

- **`survives-close.mjs`** — desktop lifecycle: close the Linux/Terminal
  window → kernel survives in the tray → relaunch → Shut Down.

- **`shoot-newtab-menu.mjs`** — screenshot the Terminal's "New Tab" context
  menu (visual regression test).

- **`disc-boot-cc.mjs`** — full disc→boot→cc integration (#303): drives the
  Setup wizard, installs `linux-base.squashfs` (served same-origin via a
  `page.route()` intercept of the R2 URL — staged once into the gitignored
  `.cache/` on first run), boots the guest, and asserts `cc` compiles a
  program returning 42 in-guest, that the squashfs is fetched exactly once
  and persists, and that a re-boot reuses the cache. **First run needs
  network** (downloads ~53 MB to `.cache/`); later runs are offline.
  Exit 0 pass · 1 fail · 2 inconclusive (boot panic — re-run).

## Run

```sh
cd scripts/linux-demo
bun install                                   # playwright lib
bunx playwright install chromium              # if not already present
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun close-crash.mjs
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun survives-close.mjs
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun shoot-newtab-menu.mjs
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs
```

The server (`python3 dev-server.py <port>`) must be running (or the
harness spawns it). Uses `?user=test` + `localStorage` seed to skip the
Log On panel; `?mocknet=1` to bypass the dial-up modal.
