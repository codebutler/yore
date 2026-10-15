# Wren documentation + core-library source — provenance

Pristine copies from the codebutler/wren fork (MIT, see `LICENSE`). Fetched
by `vendor/wren-docs/fetch.sh`; **do not hand-edit** — re-run it.

- Fork:   https://github.com/codebutler/wren.git
- Commit: 716b136f8c46b0c66b95583947af295b331f1234 (the commit `vendor/wren/build.sh` builds)

What uses it:
- `doc/*.markdown`, `doc/modules/**` — the originals of Help's adapted
  Wren pages under `docs/wren/` (guide + core-library descriptions). The
  adaptations are rewritten to pc's voice, trimmed to what our embedding
  supports, and every code example runs in
  `js/apps/help/wren-examples.test.ts`.
- `src/wren_core.c`, `src/wren_core.wren`, `src/wren_opt_*.wren` — read at
  view time by `js/apps/help/wren-store.ts` (parsed by `wren-ref.ts`) to
  list every core-library member, so the Core Library reference cannot drift
  from the VM.

Refresh after bumping `WREN_REF` in `vendor/wren/build.sh`:
```
WREN_REF=<same sha> vendor/wren-docs/fetch.sh
bun test js/apps/help
```
The tests fail on any core member with no description (or a description for
a member that no longer exists) until `docs/wren/core/*.md` catch up.
