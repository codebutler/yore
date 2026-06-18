---
paths:
  - "scripts/linux-demo/**"
---

# linux-demo — verify-loop discipline (issue #129)

Every headless test pays a 30–75s kernel boot; the suite is ~8 boots. Spend
them wisely. Full test index: `scripts/linux-demo/README.md`.

> These are **local dev harnesses** for pc's kernel / 9P / VFS / exec paths —
> they boot the *vendored* `vmlinux.wasm` (built by the
> [`nix-wasm`](https://github.com/codebutler/nix-wasm) repo, not here). There is
> no longer a kernel-boot CI gate in pc; the in-guest **Nix** and **toolchain**
> harnesses moved to nix-wasm along with the build.

- **Start with `smoke.mjs`** — boots ONCE (real `js/vfs`) and asserts
  mount + read + write/overwrite/append + `ls` in sequence. It's the cheap
  default loop; reach for the specialized tests only when touching their area.
- **Bisect interactively with `probe.mjs`** (`PROBE_CMDS='cmd1;;cmd2'`) —
  boot to a prompt, send commands one at a time, dump output, exit 2 on
  panic. Don't write a new one-off boot script for a quick question.
- **Wasm traps live in the BROWSER console, not the guest transcript.** A
  kernel-mode trap ("Aiee" panics, signature mismatches) names its faulting
  function only via `[pageerror]`. The harness's `installDebugCapture`
  (`debug.mjs`) dumps the full stack + console tail on any trap; `DEBUG=1`
  streams the console live. **New harness scripts must install it** right
  after `newPage()`.
- **Send ONE command per prompt.** Batching lines in a single `__sendInput()`
  drops everything after the first newline under newer Chromium builds. Poll
  for the prompt/output pattern instead of fixed sleeps.
- **Exit code 2 = inconclusive (boot panic), not failure** — re-run before
  investigating.
- Guest programs built via the `cbhello/build.sh` recipe MUST define
  `main(int, char**)` — a `main(void)` signature takes a broken crt path
  (no TLS init) and SIGILLs at startup.
