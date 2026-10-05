---
paths:
  - "sdk/system/kernel.ts"
  - "sdk/system/kernel/**"
  - "sdk/lib/sh.ts"
  - "sdk/lib/sh/**"
  - "apps/terminal/**"
  - "vendor/busybox/**"
  - "vendor/coreutils/**"
  - "vendor/viu/**"
  - "vendor/ghostty/**"
  - "sdk/platform/vendors/ghostty*"
  - "docs/terminal.md"
---

# Terminal subsystem — keep `docs/terminal.md` in sync

**Ghostty updates are source-only.** Check `ghostty-org/ghostty` main for the
engine, then maintain/build the exact `codebutler/ghostty` and
`codebutler/ghostty-web` commits. Never update Ghostty through npm or use a
ghostty-web release as evidence that the native engine is current. Follow
[vendor/ghostty/README.md](../../vendor/ghostty/README.md); rebuild with its
dedicated `build.sh`, and keep §22.3 and generated provenance accurate.

**The `viu` image command is also source-built, never npm.** Maintain generic
WASI changes in `codebutler/viu` and `codebutler/viuer`, pin exact source commits,
and rebuild with `vendor/viu/build.sh`. Read `vendor/viu/README.md` first; keep
§23.12 and generated provenance accurate. Do not substitute a JavaScript image
viewer or introduce GLib/ImageMagick as runtime dependencies.

**BusyBox applets are enabled by default.** Read `vendor/busybox/README.md`.
Build from upstream source with `vendor/busybox/build.sh`; never use npm.
Keep exclusions explicit and justified in `exclusions.json`; prefer fixing
portable code or disabling an unsupported feature over removing the applet.
Do not restore a command allowlist or hand-edit generated `applets.json` /
`busybox.config`. The separate ash shell configuration is intentionally small.
Update §23.13 and verify real WASI behavior as well as compilation.
Keep Yore's WASI shell separate from the Linux guest. Fix shared runtime
contracts before changing applets; sequential child execution is supported,
but do not claim or emulate fork with successful stubs.

`docs/terminal.md` is the canonical **design and implementation** record for the
terminal stack you're editing. Source comments across these directories cite it
by section number (`§X of docs/terminal.md`), so it is a live reference, not a
historical artifact — keep those references valid.

**When a change here alters terminal behavior, architecture, the
process/WASI/tty contract, the shell, or a vendored wasm build, update
`docs/terminal.md` in the same change:**

- Phase-3 "terminal breadth" work — `grep`/`sed`/`awk` (`busybox.wasm`), the
  module-worker/COEP plumbing (`sdk/platform/make-worker.ts`), BusyBox `ash` (`sh.wasm`)
  and the `yore_spawn` host bridge — goes in **§23**, the living implementation
  log. Update its status markers (✅ shipped · 🚧 in progress · ⏭ next ·
  ⛔ impossible) and milestone notes (M2a/M2b/M2c, redirections, `$()`, `pwd`).
- Changes to the V1 substrate (kernel/process model, the `Stream` contract, the
  WASI host + futex bridge, the line discipline, the uutils `/bin` mount, the
  terminal app) update the relevant **§8–§16** section.
- Rebuilt a vendored binary? Keep `vendor/busybox/SOURCE.md` and
  `vendor/coreutils/SOURCE.md` accurate, and remember `busybox.wasm` must stay
  byte-identical unless its own patch/source actually changed.

Prefer a short, honest status update over silence — if something is partial or
deferred, say so rather than implying it works.
