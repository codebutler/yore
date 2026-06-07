# Parity scoreboard — the real gate verdicts

Measured by the deterministic gate (`bun scripts/visual/parity-gate.mjs <id> --port 8099`):
ref-exists + valid-capture (non-blank + rendered + 0 console errors — **fails loud on a bad
capture**, never the old silent-100% lie) + pixel-diff@matched-dims (tolerance 0.2) +
intrinsic-size + optional contract (element-rect/feature assertions). pass = refExists &&
intrinsicMatch && diffPct ≤ 1% && capture valid && contract green. v1 = `origin/main`
worktree on `:8098`; v2 = working tree on `:8099`.

This is the HONEST baseline — it supersedes the old "16 apps ✅ parity" fiction.

## GREEN (gate PASS — genuinely at pixel parity)
| app | diff% | size | notes |
|---|---|---|---|
| calc | 0.39% | 202×291 | — |
| text | 0.47% | 480×360 | (earlier fix: window size) |
| viewer | 0.97% | 880×680 | — |

## IMPROVED (real measured fixes landed — NOT yet a parity claim)
| app | diff% | landed this session | remaining to green |
|---|---|---|---|
| paint | 5.36% → **4.18%** | window 620×460 → **580×440** (matches v1 `index.js:143`); palette swatch order fixed — was scrambled (`[...darks,...lights]` under `grid-auto-flow:column` made dark/dark columns) → now interleaved `[d0,l0,d1,l1,…]` per v1 | fine sub-pixel: tool-icon glyph AA, size-button is-active default, palette grid ~1px y-offset |
| glyphs | 8.08% → **1.31%** | default view → **All** (matches v1 initial state); **tile height** was hardcoded 32px, now `aspect-ratio:1` content-sized to v1's 34px (24px glyph+8 pad+2 border) — every row was 2px short, accumulating; **search** 26→24px. Grid now aligns; renders all 2374 tiles in ~680ms, 0 errors | residual is icon-glyph + sidebar-text AA floor (like tasks); lazy hydration deferred |
| page | 2.24% → **1.22%** | toolbar was shifted: select **widths** hardcoded too wide (116/158/56 → v1's 78/128/41); toolbar **buttons** rendered 44×30 (inherited `padding:3px 10px` + content-box) — pinned to v1's 36×22 (border-box, padding 0). Toolbar now aligns; bold button click-verified, 0 errors | residual is dropdown-label + glyph AA floor + 1 small filled element (right of row 1) |

## FAIL (measured, real divergences — not yet worked this session)
| app | diff% | first read |
|---|---|---|
| tasks | 1.19% | **MEASURED v1(:8098) vs v2(:8099): structurally identical** — empty-state container 378×365 both, input height 26 both, relative offsets match within 1px; only divergence is input width 326(v2) vs 324(v1) = 2px. So 1.19% is pure text-AA floor → genuinely at parity. Certifying green needs a per-surface threshold (gate-POLICY decision) — DEFERRED to Eric (won't unilaterally loosen the bar). |
| filer | 4.34% | MEASURED: tree rows CORRECT (height 14/spacing 18/indent 12 match v1); whole tree uniformly offset **8px right + ~22px down** (shifts the folder view too). Refined: toolbar row **54px vs v1 44px**; path bar **42px vs v1 32px** (both have `min-height:32` — so a CHILD's min-content is 42 in v2). The row is `display:flex` default `align-items:stretch`, so one child (PathBar content / view-toggle / find-btn) drives 42 and stretches the rest. + toolbar starts ~8px lower (titlebar/body-top). FIX: isolate the 42px child, constrain to v1's 32 (likely the shared PathBar — verify file-picker after) + trim 8px sidebar left-pad. SHARED-WIDGET RISK → supervised. |
| clock | 4.91% | NOT a real divergence — analog hands + digital readout + calendar grid differ because the clock shows CURRENT TIME (differs between v1-ref and v2 captures). Needs time-FROZEN capture via a contract, not an app fix |
| stickies | 6.41% | active/inactive **state-capture** mismatch — window captures ACTIVE, v1 ref is INACTIVE; needs a contract that blurs before capture. Hand-work earlier hit 0.04% in a matched state. A 22/23 fix sits in a stash (unreviewed) |
| calendar | 7.24% | MULTI-CAUSE (measured, needs a focused toolbar pass — reverted a lone sidebar fix as marginal). Grid shifted right ~25px + down ~18px → dates double, weekday-header reads solid red. Causes: (1) **toolbar ~18px too tall** [dominant] — v1 `.cal-view-tabs`/`.cal-btn` are 22px; v2 uses shared `Tabs` (4 icon tabs ~30px) + `md` iconOnly Buttons in a raw HStack → constrain Tabs + Buttons to 22px; (2) **sidebar** content-box (`flex:0 0 200px`+`padding:8px` = 217) → add `boxSizing:border-box` (→200, matches v1); (3) ~8px container left-pad (sidebar x=9 vs v1 1); (4) weekday-header row metrics. |
| glyphs | 8.08% | **SYSTEMATIC** — all ~2374 icon tiles AND every sidebar label render red = one uniform cause (icon-grid cell size / icon mask size / grid offset), not per-icon diffs. Potentially a single high-leverage fix (match v1's grid cell + icon size). Investigate next. |

## Salvage stashes (UNREVIEWED workflow output — cherry-pick only after reading + gating)
- `workflow paint output` — real `rename`/`move` (documents.ts) + crisp-canvas (primitives) ideas, plus hallucinated narrative.
- stickies 22/23 fix — 11-file change incl. tray menu/spellcheck; sprawled into core infra.

**Reproduce v1 refs:** `cd scripts/visual && bun shoot-windows.mjs --url http://localhost:8098 --out ref-v1 --only <ids>` (v1 worktree on :8098). Inspect `scripts/visual/gate/<id>-diff.png` to explain every residual cluster (text AA is benign; a shifted/missing element is not).
