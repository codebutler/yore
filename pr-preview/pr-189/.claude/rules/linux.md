---
paths:
  - "js/linux/**"
  - "js/apps/linux/**"
  - "vendor/linux-wasm/**"
  - "docs/linux.md"
---

# Linux (terminal V2) — keep the status doc current

`docs/linux.md` is the living as-built + status record for the #74 Linux/Wasm
work (a real linux-wasm kernel mounting pc's VFS over 9P). When you change
anything under these paths, update the doc **in the same change** so it never
drifts from reality:

- **Architecture / code changes** (the 9P request path, the `js/linux/ninep/`
  modules, the `trans_cb` kernel patch, boot/session/app wiring, the vendored
  artifacts) → update the matching **Architecture** / **Component reference**
  section.
- **A phase moves (A–E)** → update the **Status at a glance** table *and* the
  **Remaining work** section together. Don't leave one stale.
- **A deferred item ships** (multi-tty, `/Ctl` wiring, `cb_exec`, the Nix ladder)
  → move it out of **Remaining work** and reflect it in the status table.
- **New pinned upstream commit or rebuilt artifact** → update the provenance
  table here *and* `vendor/linux-wasm/SOURCE.md`.

Bump the **Last updated** line at the top of `docs/linux.md`. Keep it honest —
"partial" / "not started" are fine; overclaiming isn't.
