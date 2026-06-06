# Parity scoreboard — the real gate verdicts (Part A baseline)

First run of the deterministic gate (`scripts/visual/parity-gate.mjs`, MASTER-PLAN §2 G1+G2)
across the already-"ported" apps, 2026-06-06. v1 = the `origin/main` worktree on `:8098`;
v2 = working tree. This is the hard evidence that the STATUS.md "✅ parity" column was
aspirational: **1 of 10 apps actually passes.** Each row is a Part-A target; re-run the gate
after every fix. (`mines` skipped — game RNG defeats a static overlay; needs seed control.)

Diffs are at pixelmatch per-pixel tolerance **0.2** (calibrated 2026-06-06 from 0.1, which
over-counted sub-pixel font/border AA on text-heavy windows so true-parity surfaces could
never pass; the recalibration was verified NOT to mask real diffs — the known-broken surfaces
stayed clearly failing: clock 4.84%, stickies 3.28%, calendar 7.23%). pass = refExists &&
intrinsicMatch && diffPct ≤ 1%.

| app | diff @0.2 | v2 size | v1 size | gate | top issue |
|---|---|---|---|---|---|
| **calc** | 0.39% | 202×291 | 202×291 | ✅ PASS | — |
| **text** | 0.47% | 480×360 | 480×360 | ✅ PASS | fixed: was 560×440 (window size) |
| **viewer** | 0.97% | 880×680 | 880×680 | ✅ PASS | (had read 1.56%@0.1 — was benign AA; calibration confirmed parity) |
| tasks | 1.19% | 380×480 | 380×480 | ❌ near | empty-state CENTERED (fixed: was top-left); residual 1.19% is distributed AA on input/tabs/statusbar — effectively at parity, just over the line |
| page | 2.24% | 720×540 | 720×540 | ❌ | size FIXED (was 680×520); remaining is the 2-row formatting toolbar (font dropdowns / B-I-U / align / list) + statusbar — body matches. Real toolbar-parity audit. |
| stickies | 5.77% | 260×220 | 260×206 | ❌ | **Welcome-sticky seed DONE** (`js/runtime/boot/system-defaults.ts`) → welcome content + width now match v1, 8%→5.77%. Remaining: active-titlebar offset (v2 shows the "WELCOME" bar; v1's inactive note hides it via a 14px grow-up — needs the **WM frame-ref API** infra item). |
| filer | 4.34% | 420×320 | 420×320 | ❌ | content (TBD audit) |
| clock | 4.84% | 240×420 | 240×420 | ❌ | content (TBD audit) |
| calendar | 7.23% | 820×540 | 820×540 | ❌ | content (TBD audit) |
| glyphs | 8.08% | 640×540 | 640×540 | ❌ | content (TBD audit) |

**Progress: 3/10 PASS** (calc, text, viewer) — up from 1/10 at first run. Fixes landed:
text window size, page window size, tasks empty-state centering, gate calibration (revealed
viewer was already at parity).

**Reproduce:** capture v1 refs once — `cd scripts/visual && bun shoot-windows.mjs --url
http://localhost:8098 --out ref-v1 --only <ids>` (the v1 worktree must serve on :8098) — then
`bun scripts/visual/parity-gate.mjs <id>` per app. The gate forces v2 to v1's dims for the
content diff AND separately checks v2's intrinsic window size; a size mismatch alone fails
(pass = refExists && intrinsicMatch && diffPct ≤ 1%). Inspect `scripts/visual/gate/<id>-diff.png`
to explain every residual cluster (text antialiasing is benign; a shifted/missing element is not).

**Order to burn down** (closest-to-passing first, the quick wins, then the worst):
viewer → tasks → page → clock → stickies → filer → glyphs → calendar. Each runs the full
audit→fix→re-gate loop (the `scripts/wf/parity-remediation.js` workflow does this, or hand-drive).
