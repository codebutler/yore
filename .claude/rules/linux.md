---
paths:
  - "sdk/lib/linux.ts"
  - "sdk/lib/linux/**"
  - "apps/linux/**"
  - "vendor/linux-wasm/**"
  - "docs/linux.md"
---

# Linux (terminal V2) — keep the status doc current

`docs/linux.md` is the living as-built + status record for the #74 Linux/Wasm
work (a real linux-wasm kernel mounting Yore's VFS over 9P). When you change
anything under these paths, update the doc **in the same change** so it never
drifts from reality:

- **Architecture / code changes** (the 9P request path, the vendored JS engine in
  `vendor/linux-wasm/runtime/` — synced from the nix-wasm repo, never hand-edited —
  the `trans_cb` kernel patch, pc's thin glue (`sdk/lib/linux.ts` +
  `sdk/lib/linux/internal/`), the vendored artifacts) → update the matching **Architecture** /
  **Component reference** section.
- **A phase moves (A–E)** → update the **Status at a glance** table _and_ the
  **Remaining work** section together. Don't leave one stale.
- **A deferred item ships** (multi-tty, `/Ctl` wiring, `cb_exec`, the Nix ladder)
  → move it out of **Remaining work** and reflect it in the status table.
- **New pinned upstream commit or rebuilt artifact** → update the provenance
  table here _and_ `vendor/linux-wasm/SOURCE.md`.

Bump the **Last updated** line at the top of `docs/linux.md`. Keep it honest —
"partial" / "not started" are fine; overclaiming isn't.

## NO host-typed guest input — the hard rule

The guest is a real Linux system. Its environment, daemons, and login shell
come from the **guest image** (nix-wasm `userspace/system.nix` `/etc/profile` +
`environment.variables`, `userspace/init.nix` inittab). pc's
`sdk/lib/linux.ts` must not type into a guest console to make the
guest "just work".

This is the same class of puppeteering CLAUDE.md bans for Wine: driving
another program's UI so a demo looks finished. A login shell that prints
`export DISPLAY=:1` because the host waited for `# ` and injected keystrokes
is not a working system — it is the host operating the guest. It races getty,
shows up as garbage in the user's Terminal, and bit-rots the moment the
prompt format changes.

**Banned outright**, in `sdk/lib/linux.ts`, `sdk/lib/linux/` and `apps/linux/`:

- Writing `export DISPLAY=…` / `GDK_USE_XSHM` / `QT_X11_NO_MITSHM` /
  `WAYLAND_DISPLAY` / `XDG_RUNTIME_DIR` (or any other login-shell env) onto
  an hvc — user Terminal **or** the hidden control console.
- Waiting for a `# ` / `$ ` prompt and then injecting keystrokes.
- Appending to `/root/.profile` or `/etc/profile` from the host.
- Prefixing `launchGuestApp` commands with env the image should already export
  (`( DISPLAY=:1 GDK_USE_XSHM=0 ${cmd} & )`).
- Starting image-owned daemons by typing them on an hvc (`waylandproxyd`,
  `sommelier`, `ninepd`, …). Those belong in inittab. Sommelier `--parent`
  and `sommelier -X` already autostart from `userspace/init.nix`.

**Allowed:**

- `launchGuestApp` writing `( ${cmd} & )` on the reserved control console
  when the user picked an app from the tray — a user-initiated exec, not
  env/daemon injection.
- Ctrl-D / `reset()` on console close (hangup).
- Host-side work: loading Greenfield, virtio-wl, vsock, the /Linux 9P mount.

**What to do instead:** bake it in nix-wasm. `environment.variables.DISPLAY = ":1"`,
`GDK_USE_XSHM=0`, `QT_X11_NO_MITSHM=1` in `userspace/system.nix` (and the
matching `environment.etc."profile".text` exports). Xwayland's `-noreset` is
the same class: sommelier patch `0005-xwayland-noreset`, not a typed
`pkill`/`sommelier -X` restart after Ctrl-C. If the published ISO is
stale, republish the linux channel — do not paper over it by typing. If you
can't bake it yet, **leave the gap visible** (`cannot open display:`) and say
so plainly.

The mechanical gate is `sdk/lib/linux/internal/no-typed-guest-env.test.ts` (the host) and
`apps/linux/no-typed-guest-env.test.ts` (the app). Do not weaken either to
make a workaround compile.

## Driving Debian / Wayland GUI apps & recording demos in `agent-browser`

- **Persist OPFS across runs with `--profile <dir>` and a consistent origin.**
  Never install Debian packages (GNOME, GTK, X11 apps) in an ephemeral browser
  session; an OPFS data disk under `--profile` survives restarts and avoids
  repeating multi-minute `apt install` runs. OPFS is origin-scoped, so always
  reopen the exact same host and port (e.g. `http://localhost:8765`, not
  alternating with `http://127.0.0.1:8765`).
- **Use the local Wisp relay for fast `apt` downloads.** Start
  `node scripts/e2e/wisp-local-relay.mjs` and point YoreNet's Wisp URL at it
  rather than pulling hundreds of megabytes through a remote public Wisp relay.
- **Redirect background daemon/compositor output away from the interactive PTY.**
  Launch nested compositors or daemons with `cmd >/tmp/cmd.log 2>&1 &` (never
  bare `&` attached to `pts/0`): a stray `Ctrl+S` in the terminal sends PTY XOFF
  and deadlocks any process (`dbus-daemon`, `gnome-shell`) writing to stderr on
  that PTY.
- **Verify 1:1 Wayland canvas aspect ratio before recording.** After opening or
  repositioning a Wayland window, check `canvas.width === Math.round(clientWidth)`
  and `canvas.height === Math.round(clientHeight)` (or DPR-scaled equivalents)
  and inspect a full-resolution screenshot so a squished/stretched canvas is
  caught before recording.
- **Close Yore document windows before mutating VFS fixtures programmatically.**
  Apps like Text flush on close; close open `text`/`filer` windows first, wait
  briefly, then write fixtures with `files.writeText(path, text)` (not
  `files.write()`, which expects a `FileRecord`).
