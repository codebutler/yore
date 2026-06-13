# scripts/linux-demo

Headless end-to-end test for the **Linux/Wasm VFS-over-9P bridge** (ticket #74,
`docs/linux.md`). It boots the vendored `vmlinux.wasm` in headless Chromium and
checks that real Linux (BusyBox) reads files from a JS VFS at `/mnt/pc` over our
`trans_cb` 9P transport.

It exercises the whole stack, nothing stubbed:

```
BusyBox ls  →  v9fs  →  trans_cb.request()            (kernel patch, vendor/linux-wasm/)
            →  wasm_driver_9p_request()                (host import)
            →  js/linux/ninep/host-call.js → ring      (Atomics-blocks the task worker)
            →  js/linux/boot.js: transport.run()        (services the ring, this thread)
            →  js/linux/ninep/server.js (9P2000.L) → vfs.*
```

`index.html` boots via `js/linux/boot.js` over a seeded `MemVfs` (so the test is
self-contained); the real `linux` app passes pc's `js/vfs` instead.

## Run

```sh
cd scripts/linux-demo
bun install                                   # playwright lib
bunx playwright install chromium              # if not already present
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun run.mjs
```

`run.mjs` spawns the repo's `dev-server.py` (which sets `COOP: same-origin` +
`COEP: require-corp` for `SharedArrayBuffer`), drives the boot, runs
`ls -la /mnt/pc/Home` + `cat /mnt/pc/Home/hello.txt`, and exits non-zero unless
the files come back over 9P. `SHOT=out.png` captures a screenshot; `CHROME_BIN`
overrides the Chromium binary.

## Multi-tty test (`multitty.mjs` + `multitty.html`)

Verifies the §13.1 multi-tty model: **one** kernel (via `js/linux/kernel-service.js`),
**three independent hvc consoles**, one shell each. It boots the kernel once,
opens consoles 0/1/2, waits for a shell prompt on each, sends a distinct marker
+ `tty` to each, and **fails unless each marker shows only in its own console**
(independent shells) — proving the `vtermno` routing (kernel `hvc_wasm`
multi-console → runtime → `boot.js` `console(n)`) and the inittab-respawned
per-`/dev/hvcN` shells.

```sh
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun multitty.mjs   # SHOT=multitty.png
```

> Requires the **multi-console** kernel artifacts (8 hvc lines + devtmpfs); the
> single-console kernel only drives console 0.

## Combined smoke test (`smoke.mjs`) — the cheap default loop

Each `.mjs` test pays a 30–60s kernel boot. `smoke.mjs` boots ONCE (over the
real `js/vfs`, `realvfs.html`) and runs the per-boot assertions in sequence:
9P mount, `cat` of a host-seeded file (read path), write/overwrite/append
round-trip to the host VFS, and `ls` read-back. Prefer it as the first verify
step; reach for the specialized tests below when touching their area.

```sh
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun smoke.mjs   # SHOT=smoke.png
```

## More headless tests

Same pattern (spawn `dev-server.py`, drive headless Chromium). Several boot the
kernel; the #108 panic is fixed for realistic use, so single-/light-load tests
are reliable (the residual #118 only bites under ~8 hammering shells — these
still exit 2 on a boot panic, re-run):

- **`wall.mjs`** (`wall.html`) — utmp session accounting: `who` on console 0 must
  list the root sessions on hvc0/1/2 (each console boots getty → `login -f root`,
  which records the session via musl's file-backed utmpx —
  `vendor/linux-wasm/patches/musl/`), then `wall` from console 0 must land on
  consoles 1 AND 2. Uses `wall /tmp/m` (a file, not `echo … | wall` — pipes of
  builtins hit the NOMMU fork wall).
- **`probe.mjs`** — interactive dev aid, not a test: boot to a console-0 prompt,
  send `PROBE_CMDS` (`;;`-separated) one at a time, dump output, exit 2 on a
  kernel panic. For bisecting guest-side breakage from a live shell (e.g.
  `PROBE_CMDS='who;;login -f root' bun probe.mjs` pinned the set*id trap).
- **`resize.mjs`** — TIOCSWINSZ: resize a console, assert `stty size` reflects it.
- **`writes.mjs`** — Phase B: `echo`/`>>` into `/mnt/pc/Home/*` round-trips to the real VFS.
- **`ctl-e2e.mjs`** (`ctlvfs.html`) — `/Ctl` over 9P: `open`/`notify`/`clipboard` (the real `js/clipboard.js` mirror).
- **`survives-close.mjs`** — §13.1 lifecycle on the desktop: close → kernel survives (tray) → relaunch → Shut Down.
- **`exec.mjs`** — Phase C: exec an arbitrary program (a copied busybox `.wasm`) from the root ramfs **and from the 9P VFS** (`/mnt/pc`), proving `binfmt_wasm` + the host bridge run programs beyond the baked-in image once VFS files report executable.
- **`exec-prog.mjs`** (`exec-prog.html`) — Phase C end-to-end: build a **non-BusyBox** program (`cbhello/`, from C via the `wasm32-linux-musl` toolchain — see `cbhello/build.sh`), seed it into the MemVfs, and exec it from `/mnt/pc/Home/cbhello`. Proves the kernel runs arbitrary user-built wasm; the build recipe seeds Phase E's stdenv.
- **`threads.mjs`** (`threads.html`) — the N2 feasibility gates: **pthreads** (create/join/return values/shared atomics — needs the musl clone-varargs fix, `patches/musl/0001`) and **POSIX file locking** (flock + fcntl on ramfs AND the 9P mount — needs `CONFIG_FILE_LOCKING` + the server's `Tlock`/`Tgetlock`). Program in `cbthreads/` (cbhello-style recipe).
- **`exec-cpp.mjs`** (`exec-cpp.html`) — #139 Gate 0.1: exec `cbcpp/cbcpp.wasm` (C++ against the `build.sh cxx` libc++ stack) from the 9P VFS and assert static init, heap, RTTI, wasm-EH exceptions, TLS, pthreads and `std::thread` all work in-guest.
- **`exec-clang.mjs`** (`exec-clang.html`) — #139 Gate 0.2 GO/NO-GO: exec the guest-ABI `clang --version` + `wasm-ld --version` from the 9P VFS. The binaries (~100MB, never committed) come from the `clang-guest-<sha12>` release asset — `.github/workflows/linux-wasm-clang.yml` builds them (`build.sh guest-clang`), uploads the asset, extracts it into `guest-clang/` (gitignored) and runs this probe in the job.
- **`exec-prog-nix.mjs`** (`exec-prog-nix.html`) — Phase E/N1 end-to-end: seed a **read-only content-addressed `/nix` store** with `cbhello`, register it as the `nix` 9P export, mount it at `/nix` over the **same `trans_cb` ring** as `/mnt/pc` (two mounts, isolated by connection id), and exec the program from its content-addressed `/nix/store/<hash>-cbhello-1.0/bin/cbhello` path.

## Debugging guest traps (`debug.mjs`, `DEBUG=1`)

`run.mjs`/`smoke.mjs`/`probe.mjs` install `installDebugCapture(page, label)`:
any non-noise `[pageerror]` prints the **full error stack (wasm frames
included) plus the recent browser-console tail** — the page console is where
kernel-mode wasm traps name the faulting function (e.g. the set\*id panic's
`RuntimeError: function signature mismatch` at `__wasm_syscall_3`), which no
guest-transcript check can see. `DEBUG=1` additionally streams every browser
console message live. New harness scripts should install it too.

> Needs cross-origin isolation (the dev-server provides it) and a Chromium
> Playwright can launch. The kernel artifacts come from `vendor/linux-wasm/`
> (`build.sh` regenerates them — heavy toolchain, see that dir's `SOURCE.md`).
