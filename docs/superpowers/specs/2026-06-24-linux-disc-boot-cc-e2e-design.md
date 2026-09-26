# e2e coverage for the Linux disc→boot→cc path (#303)

**Date:** 2026-06-24
**Ticket:** #303 (follow-up to #300)
**Status:** design approved, ready for plan

## Problem

#300 switched the Linux app to fetch `linux-base.squashfs` from R2 via the disc
installer (`ensurePackageBytes("linux-base")`) and boot it over virtio-blk, with
the compiler installed on demand in-guest (`nix-env -iA guest-cc`). Every piece
is verified **individually** — nix-wasm's `devtools-e2e` proved `cc→42` against
the identical cache+squashfs, `curl` verified R2 serving/headers,
`sdk/system/packages.test.js` unit-tests `ensurePackageBytes`/`installCore`, and
Omnia/sample prove the disc system. But **no test drives the full pc-browser
path end to end**: app launch → Setup wizard → squashfs install → guest boot from
squashfs → `cc` in-guest. A future engine re-sync or registry bump could silently
break the integration of those proven pieces.

## Goal

A manual Playwright harness that drives the real pc path headlessly and asserts
`cc` produces `42` in-guest, plus the install-path facts around it, so the
disc→boot→cc integration can't regress unnoticed.

Non-goals: CI wiring (deferred — see "Positioning"), re-testing the kernel/9P
internals already covered in nix-wasm, shrinking or committing the squashfs.

## Positioning: manual now, CI-gated later

Lives with the other app-level Linux harnesses in `scripts/linux-demo/`, run
on-demand (locally or against a PR preview), **not** wired into CI yet. The
reason is **cost**, not flakiness: a full boot takes tens of seconds and the
first `cc` triggers a tens-of-MB wasm compile. The structure (clear exit codes,
self-contained server spawn) keeps it promotable to a CI job later.

The #108/#118 "Aiee" boot panics are **closed/fixed** (`patches/0004` force
single-CPU + `patches/0005` 16K kernel stacks; the residual was synthetic
8-terminal concurrency, not this single-console path). The harness keeps a cheap
`panicked() → exit 2` guard for parity with the sibling harnesses and as a clear
signal if a regression ever resurrects the panic — but the design does **not**
treat the harness as inherently flaky and adds no retry logic.

## Approach

### Squashfs staging + route-interception (the same-origin mechanism)

The 53 MB `linux-base.squashfs` is the only non-vendored artifact (the kernel
`vmlinux.wasm` and the `cc` toolchain nars in `vendor/linux-wasm/nix-cache/` are
already vendored and served same-origin over 9P). Per the disc-packages rule
"CI never hits the live Worker," the harness must not depend on R2 at run time,
yet must not bloat git with 53 MB.

Resolution: **download once to a gitignored local cache, then Playwright
route-intercept the R2 URL** to fulfill from those bytes.

- **Stage:** on startup, ensure `scripts/linux-demo/.cache/linux-base.squashfs`
  exists; if absent, fetch it from the registry's R2 URL and save. First run
  needs network; every later run is fully offline. Add
  `scripts/linux-demo/.cache/` to `.gitignore`.
- **Intercept:** `page.route()` the registry's `linux-base` URL and `fulfill`
  from the staged bytes, incrementing a **hit counter** on each interception.
  The real `ensurePackageBytes → installCore → registry` path runs unchanged —
  only the network response is swapped. This is what makes the install
  "same-origin" without a committed fixture or a live-Worker dependency.

The R2 URL to match comes from the registry (`getPackage("linux-base").url`),
read in-page so the harness can't drift from the real entry.

### Driving the in-guest command

Use the published console API directly rather than scraping xterm DOM rows:
`loadAppModule("linux").openConsole()` returns
`{ write(bytes|str), onData(cb)→unsub, resize, kill }` — a raw byte stream to the
console's autologin shell. The harness accumulates `onData` bytes into a buffer
and asserts against deterministic sentinel markers it writes around each step.

## Flow

1. **Boot desktop.** Spawn `python3 dev-server.py <port>`; launch headless
   Chromium (`--no-sandbox`; honor `CHROME_BIN` / `PLAYWRIGHT_BROWSERS_PATH` like
   the siblings). Seed `localStorage`: `yore.boot.mobileWarningDismissed=1` and
   `yore.term.defaults` = `{ renderer: "xterm", shell: "ash" }`. Read the
   `linux-base` URL from the registry and install the counting route.
   `goto ?user=tux`, wait for `yore-taskbar`.
2. **Launch + drive the wizard.** `openApp("linux")` triggers the Setup wizard
   (Welcome → Install → progress → Finish). Click it through, reusing the
   wizard-driving logic in `gyore-wayland-render.mjs`. The install fetch resolves
   from the intercepted route.
3. **Wait for boot.** Poll for the console prompt; if the terminal text shows a
   panic, **exit 2** (inconclusive, defensive).
4. **Assert install path.**
   - Route hit **exactly once**.
   - Squashfs persisted: `vfs.stat("/Home/Library/Discs/linux-base.squashfs")`
     is present.
5. **Run cc.** Open a console; write a heredoc script bracketed by sentinels:
   - `which cc` → expect **not found** (proves `cc` is not pre-baked in the
     squashfs — it must be installed on demand).
   - `nix-env -iA guest-cc` → succeeds. Because the staged squashfs ships no
     compiler and the **only** available substituter is the same-origin vendored
     `/nix-cache` (9P), a successful install + a subsequently-resolvable `cc`
     together prove the nix-cache path. Assertion leans on the
     `which cc` fail-then-succeed ordering, **not** on parsing nix substituter
     log lines (brittle).
   - Write `/tmp/h.c` whose `main` returns 42; `cc /tmp/h.c -o /tmp/h && /tmp/h;
     echo "RC=$?"`.
   - Assert `RC=42` appears between the sentinels.
6. **Re-boot cache check.** `quitApp("linux")` (shuts down the kernel),
   relaunch, wait for boot. Assert the route hit count is **unchanged (still
   1)** — the squashfs is read from the persisted VFS record, not re-fetched.
   A panic on this second boot is also **exit 2** (inconclusive).
7. **No errors throughout.** Collect `pageerror` and any desktop BSOD, filtering
   the known `host glue` / `secondary cpu` noise the siblings filter. Assert
   none occurred.

## Assertions (success criteria)

| # | Assertion | How |
|---|-----------|-----|
| A | Squashfs fetched exactly once | route hit counter == 1 after first boot |
| B | Squashfs persisted | `vfs.stat("/Home/Library/Discs/linux-base.squashfs")` truthy |
| C | `cc` not pre-baked | `which cc` reports not-found before `nix-env` |
| D | guest-cc installs from vendored nix-cache | `nix-env -iA guest-cc` succeeds and `cc` resolves after (only substituter is same-origin `/nix-cache`) |
| E | `cc` compiles + runs → 42 | `RC=42` between sentinels |
| F | Re-boot uses cache (no re-fetch) | route hit counter still == 1 after shutdown+relaunch |
| G | No page errors / BSOD | no unfiltered `pageerror`, no BSOD element |

## Exit codes

- **0** — all assertions pass.
- **1** — a real assertion failed.
- **2** — inconclusive (a boot panic appeared; defensive — not expected on this
  realistic single-console path).

## Files

- **New:** `scripts/linux-demo/disc-boot-cc.mjs` — the harness.
- **Edit:** `.gitignore` — add `scripts/linux-demo/.cache/`.
- **Edit:** `scripts/linux-demo/README.md` — add a bullet under "App-level
  Playwright harnesses" describing `disc-boot-cc.mjs` and its first-run network
  requirement (R2 download to the local cache).

## Reused patterns / references

- Server spawn, headless launch flags, `localStorage` seeding, `panicked()`
  guard, exit-code convention: `scripts/linux-demo/survives-close.mjs`.
- Wizard-driving clicks (Install → Finish): `scripts/linux-demo/gyore-wayland-render.mjs`.
- Same-origin fixture + route/fetch-counting + `vfs.stat` persistence assertions:
  `scripts/e2e/disc-install.mjs`.
- Console API shape: `openConsole()` in `sdk/lib/linux.js`.
- Registry entry / R2 URL: `getPackage("linux-base")` in `sdk/system/packages/internal/registry.js`.

## Open questions for implementation

- Exact prompt string / readiness signal to poll for after boot (confirm against
  a live boot; the autologin shell prompt is `~ #` per `docs/linux.md`).
- Whether `nix-env -iA guest-cc` needs an explicit channel/attr path argument in
  this environment, or resolves from the 9P `/nix-cache` as configured — confirm
  during a first manual run.
