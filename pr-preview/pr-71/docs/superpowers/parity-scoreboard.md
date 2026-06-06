# Parity scoreboard — the real gate verdicts (Part A baseline)

First run of the deterministic gate (`scripts/visual/parity-gate.mjs`, MASTER-PLAN §2 G1+G2)
across the already-"ported" apps, 2026-06-06. v1 = the `origin/main` worktree on `:8098`;
v2 = working tree. This is the hard evidence that the STATUS.md "✅ parity" column was
aspirational: **1 of 10 apps actually passes.** Each row is a Part-A target; re-run the gate
after every fix. (`mines` skipped — game RNG defeats a static overlay; needs seed control.)

| app | content diff @ matched dims | v2 size | v1 size | gate | top issue |
|---|---|---|---|---|---|
| **calc** | 0.93% | 202×291 | 202×291 | ✅ PASS | — |
| **text** | 0.84% | 480×360 | 480×360 | ✅ PASS | fixed: was 560×440 (window size) |
| viewer | 1.56% | 880×680 | 880×680 | ❌ | near-parity: distributed sub-pixel AA on toolbar icons + tab labels + a 1–2px sidebar-divider/toolbar offset — structure matches; needs per-element rect confirm |
| tasks | 2.08% | 380×480 | 380×480 | ❌ | content (TBD audit) |
| page | 3.25% | 720×540 | 720×540 | ❌ | size FIXED (was 680×520); remaining 3.25% is entirely the 2-row formatting toolbar (font dropdowns / B-I-U / align / list buttons) + statusbar — body matches. Real toolbar-parity audit. |
| clock | 5.75% | 240×420 | 240×420 | ❌ | content (TBD audit) |
| stickies | 8.00% | 220×180 | 260×206 | ❌ | missing Welcome-sticky seed (`system-defaults.js:190`); active-only titlebar offset (deferred); size |
| filer | 9.71% | 420×320 | 420×320 | ❌ | content (TBD audit) |
| glyphs | 10.17% | 640×540 | 640×540 | ❌ | content (TBD audit) |
| calendar | 11.09% | 820×540 | 820×540 | ❌ | content (TBD audit) |

**Reproduce:** capture v1 refs once — `cd scripts/visual && bun shoot-windows.mjs --url
http://localhost:8098 --out ref-v1 --only <ids>` (the v1 worktree must serve on :8098) — then
`bun scripts/visual/parity-gate.mjs <id>` per app. The gate forces v2 to v1's dims for the
content diff AND separately checks v2's intrinsic window size; a size mismatch alone fails
(pass = refExists && intrinsicMatch && diffPct ≤ 1%). Inspect `scripts/visual/gate/<id>-diff.png`
to explain every residual cluster (text antialiasing is benign; a shifted/missing element is not).

**Order to burn down** (closest-to-passing first, the quick wins, then the worst):
viewer → tasks → page → clock → stickies → filer → glyphs → calendar. Each runs the full
audit→fix→re-gate loop (the `scripts/wf/parity-remediation.js` workflow does this, or hand-drive).
