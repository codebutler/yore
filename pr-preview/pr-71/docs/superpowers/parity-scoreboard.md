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

## FAIL (measured, real divergences — not yet worked this session)
| app | diff% | first read |
|---|---|---|
| tasks | 1.19% | text-AA floor — empty-state centered already; residual is distributed AA on input/tabs/statusbar. Likely already at parity; needs a CONTRACT (element-rect + justified per-surface threshold), not an app change |
| page | 2.24% | size fixed earlier; remaining is the 2-row formatting toolbar (font dropdowns / B-I-U / align / list). Real toolbar audit |
| filer | 4.34% | unread |
| clock | 4.91% | unread |
| stickies | 6.41% | active/inactive **state-capture** mismatch — window captures ACTIVE, v1 ref is INACTIVE; needs a contract that blurs before capture. Hand-work earlier hit 0.04% in a matched state. A 22/23 fix sits in a stash (unreviewed) |
| calendar | 7.24% | unread |
| glyphs | 8.08% | unread |

## Salvage stashes (UNREVIEWED workflow output — cherry-pick only after reading + gating)
- `workflow paint output` — real `rename`/`move` (documents.ts) + crisp-canvas (primitives) ideas, plus hallucinated narrative.
- stickies 22/23 fix — 11-file change incl. tray menu/spellcheck; sprawled into core infra.

**Reproduce v1 refs:** `cd scripts/visual && bun shoot-windows.mjs --url http://localhost:8098 --out ref-v1 --only <ids>` (v1 worktree on :8098). Inspect `scripts/visual/gate/<id>-diff.png` to explain every residual cluster (text AA is benign; a shifted/missing element is not).
