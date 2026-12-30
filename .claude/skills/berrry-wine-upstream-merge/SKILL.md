---
name: berrry-wine-upstream-merge
description: Check upstream vgrichina/berrry-wine for new commits, merge them into Eric's codebutler/berrry-wine fork, and re-vendor the result into pc. Use when asked to "check upstream", "merge upstream berrry-wine", "update the Wine engine", or "re-vendor wine".
---

# berrry-wine: upstream check, fork merge, re-vendor

The Wine app's engine is `vendor/berrry-wine/`, built from an exact commit of
**codebutler/berrry-wine** (the fork). The fork periodically takes upstream
**vgrichina/berrry-wine**. Read `.claude/rules/wine.md` first; its rules bind
every step here:

- Upstream is **fetch-only**. Never open issues, PRs or comments there.
- Push the fork's merge **straight to its `main`**. Don't open a PR on the fork.
- **Nothing in the fork may mention pc or Yore.** That covers code, comments,
  commit messages and file names.
- Don't drop fork behaviour pc relies on. Things it has needed: PuTTY's
  released-key handling in `ToAsciiEx`, the retained `GetKeyboardState`
  snapshot, and Worker image decoding.

## 1. Check (always; it is cheap)

Clone the fork fresh into `$TMPDIR`. Temp directories get wiped between
sessions, so never reuse an old clone.

```sh
D=$TMPDIR/bw; rm -rf "$D"
git clone -q https://github.com/codebutler/berrry-wine "$D" && cd "$D"
git remote add upstream https://github.com/vgrichina/berrry-wine
git fetch -q upstream
git rev-list --left-right --count main...upstream/main   # fork-only, upstream-new
git log --format=%s main..upstream/main | sed -E 's/[:(].*//' | sort | uniq -c | sort -rn | head -25
git diff --stat main...upstream/main | tail -1
git log --format=%s main..upstream/main | grep -viE '^(snapshot|docs|ops|tests?)' | head -60
```

Run it with `allowed_domains: ["github.com"]`. Report how many commits are new,
the date range, and the themes, split into:

- generic Win32, GDI or DirectX fixes (worth having),
- interpreter or performance work,
- upstream's per-app automation and play-through docs. pc never adopts these
  (no-app-specific-hacks rule).

**If the user asked only to check, stop here** and ask whether to merge.

## 2. Merge into the fork

```sh
git checkout -b merge-upstream main
git -c rerere.enabled=false merge --no-ff upstream/main
```

- **Never run `git reset`, `git checkout -- .` or `git stash` during the
  merge.** Any of them can drop `MERGE_HEAD` without a word, and the merge then
  quietly turns into an ordinary commit. Unstage a single file with
  `git restore --staged <file>` only. If `MERGE_HEAD` is lost, write it back
  (`git rev-parse upstream/main > .git/MERGE_HEAD`, plus `MERGE_MSG` and an
  empty `MERGE_MODE`) and re-stage.
- **Look for duplicate work before resolving.** On a long-diverged merge, many
  conflicts are both sides fixing the same bug. Take the more complete side,
  then re-add only the other side's unique behaviour.
- **Builtin DLL slots** (`dll-registry`, the `$loadlib*` tables): when both
  sides claim one slot, upstream keeps it and the fork's entries move to new
  slots.
- **`src/api_table.json`** is append-only, and `id` must equal the array index.
  Take upstream's file, then append the fork-only rows with fresh ids.
- **Generated files**: don't hand-merge them. Regenerate after resolving:
  ```sh
  node tools/gen_api_table.js
  node tools/gen_dispatch.js
  node tools/gen-region-map.js
  node tools/gen-host-import-sigs.js
  ```

### The build's gates

`bash tools/build.sh` must pass. On a merge, the gates that usually fail are
these:

- **WATX provenance**: run `node tools/check-watx-provenance.js --update`. It
  prints a manifest digest. Add an entry to `tools/watx-src/CHANGELOG.md` that
  quotes that digest verbatim, then rerun `--update`.
- **Callback-ownership census**
  (`tools/callback-ownership-census.json`): don't rewrite upstream's census.
  Keep it, update only its structural fields, and add a review file in
  `tools/callback-ownership-reviews/`. Its name must sort last, so add one more
  leading `z` than the current last file, e.g. `zzz…z-upstream-merge-<YYYYMMDD>.json`.
  Each revision is `{file, name, baseSHA256, sha256, reason}`, with
  `baseSHA256` anchored to the latest *reviewed* hash of that file. Copy the
  shape and reason text from the previous merge's file
  (`…-upstream-merge-20261125.json`).
- **WAT duplicate census**: run `node tools/wat-dup-census.js --record`.
- **Silent stubs**: if `tools/check-silent-stubs.js` fails on its
  `EXPECTED_SHA256` pin, diff its `--list` output against upstream's. Update the
  pin only when every change is an expected merge result.

### Unit tier against a control

About a quarter of the unit tests fail on any machine that lacks the
uncommittable binaries. Compare against pure upstream, not against zero:

```sh
bash test/run-all.sh unit -j8 --timeout=40 > $TMPDIR/merged.txt     # in the merge
git worktree add $TMPDIR/bw-up upstream/main                         # control
(cd $TMPDIR/bw-up && bash test/run-all.sh unit -j8 --timeout=40 > $TMPDIR/up.txt)
```

Diff the FAIL and TIME lists. Rerun every merge-only failure on its own, both
on the merge and on the pre-merge fork `main`. Fix any that are real. On the
2026-11-25 merge, 5 of the 16 were real: duplicate `let` declarations in merged
test files, a fixture that predated a fork change, and two fork features that
upstream had since done better.

### Push

```sh
git log --format=%B main..HEAD; git diff main | grep -i -E "\byore|\bpc's|\bin pc\b|codebutler/(pc|yore)"
git checkout main && git merge --ff-only merge-upstream && git push origin main
```

The grep must find nothing before you push.

## 3. Re-vendor into pc (on a pc branch, never on `main`)

1. Set `FORK_REF` in `vendor/berrry-wine/fetch.sh` to the fork's new `main`
   sha. Then run `bash vendor/berrry-wine/fetch.sh`. It needs the network, so
   run it unsandboxed. To build a local checkout instead, set
   `BERRRY_WINE_FORK_URL=<path>`.
2. If the runtime now loads new `lib/` scripts, add them to `LIB_FILES` or
   `RENDER_FILES` in `fetch.sh`, and to `RUNTIME_SCRIPTS` in
   `apps/berrrywine/wine-common.ts`, in load order.
3. Update the provenance block in `vendor/berrry-wine/SOURCE.md`: the vendored
   snapshot sha and date, the new upstream base sha and date, the number of
   commits merged, and what changed for pc.
4. Regenerate the catalog from the pinned checkout:
   `bun scripts/build-wine-catalog.mjs --fork=<checkout>`, then
   `bun scripts/extract-wine-catalog-icons.mjs --missing`. Do not drop
   programs.
5. Run the gates: `bun test apps/berrrywine`, then
   `bun run lint && bun run format:check && bun run typecheck`.
6. Look at the result, per CLAUDE.md:
   - Run `scripts/e2e/wine-ws2-surface.mjs`.
   - Render PuTTY against a reference from `origin/main`
     (`git worktree add /tmp/pc-ref origin/main` and a second
     `dev-server.py` port). PuTTY must show its tree, its radios and its
     buttons.
   - Spot-check a 16-bit game, a screen saver and a GPU-stream title
     (Quake III).

   If pc renders wrong but `node test/run.js --exe=… --png=…` on the fork
   renders right, the bug is on the pc side.
7. Write the blog post (`session-blog-post` skill) and open the PR with
   screenshots (`gh pr create --attach`).
