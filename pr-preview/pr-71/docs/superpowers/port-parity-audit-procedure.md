# Port-Parity Audit — the procedure for verifying any v1 → v2 file port

**Run this before any ported file/surface may be called "done."** It is the audit
that the per-fix "looks plausible + compiles + low pixel-%" checks kept failing —
it produces an evidence-backed, quantified punch-list driven from the v1 SOURCE,
not from how complete the v2 looks. Piloted on the taskbar (2026-06-02): it found
**78 divergences (38 divergent, 33 missing, 7 faked) under 93 matched ⇒ ~54% real
parity**, independently re-deriving every issue the user had spotted by eye plus
~70 more — where the prior pixel-diff had reported "1.1% diff, colorsMatch=true."

## Why the old checks failed (what this fixes)
- **Pixel-% is blind** to a missing drag interaction, a hardcoded list, a wrong
  z-order, a dead code path. A small-area glyph at 1.1% reads "match."
- **The author judged its own work** — a thin scope reads complete to the agent
  that wrote it. Only an independent re-read of v1 catches the gap.
- **Comments lied.** v2 said "(e) VFS subscription … deferred flag lifted" while
  the code only built hardcoded pins. "Present in source" ≠ "live at runtime."

## The procedure (one audit Workflow per surface)

### 0. Enumerate the v1 SOURCE set
List EVERY v1 file that implements the surface — JS behavior AND CSS — plus the
v2 unit(s) each maps to. Drive from v1: you enumerate v1's units and check v2 has
each, never the reverse (the reverse can't see what's missing). Taskbar example:
`quick-launch.js`, `task-buttons.js`, `start-menu.js`+`cb-start-menu.css`,
`tray.js`/`clock.js`/`show-desktop.js`/`volume.js`/`context-menu.js`/`cb-taskbar.js`,
and the full `cb-taskbar.css` → the `js/system/taskbar/*.tsx` units.

### 1. AUDIT — one opus auditor per v1 source file (parallel)
Each auditor:
- Reads the ENTIRE v1 file line-by-line AND the ENTIRE v2 unit. No skimming.
- For EVERY v1 unit — function, event handler, style rule, state, persisted
  value, edge case, animation — locates the v2 equivalent and classifies:
  - **matched** — cite BOTH the v1 `file:line` AND the v2 `file:line` + exact
    values. *A "matched" with no v2 ref is INVALID → downgrade to `missing`.*
  - **divergent** — v1 value vs v2 value, both refs (e.g. gap 2px vs 4px; menu
    z 800-below-bar vs 100000-above-bar).
  - **missing** — v1 ref, `absent` in v2.
  - **faked** — a v2 comment or code *claims* the feature but there is **no live
    runtime path** (the quick-launch "VFS subscription" comment over a hardcoded
    list; a Pin-to-Taskbar TSDoc whose items array omits the Pin item; a keyframe
    with zero call sites). This is the highest-value bucket — it catches the lies.
- Is told: do NOT flatter v2; assume v2 is incomplete until proven; every row
  carries a real `file:line` on the v1 side and a `file:line` OR `absent` on v2.

### 2. RENDER — one eyes-on pass (real browser)
Render v1 vs v2 at MATCHED dimensions and enumerate every VISIBLE divergence,
then cross-check against the static auditors. This catches what reading cannot —
e.g. start-button `#FCFFFF` vs `#EBEEEE` and bar `#C5CFE1` vs `#E4E9F0` where BOTH
sources "reference `var(--bg-window)`" but composite differently. Also exercise
interactions the static read can't prove (drag a quick-launch icon — does anything
happen? open the menu — does it cover the bar?).

### 3. SYNTHESIZE — one opus merge
- Merge + dedupe all auditors + the render into ONE severity-ranked list.
- **REJECT any row without a real `file:line`/value on both sides** — independently
  re-verify the high/faked claims by reading the v2 files + `grep` (e.g.
  `grep -c attention window-manager` → 0 proves the auto-dismiss is missing).
- Add any VISIBLE render divergence the static auditors missed (high).
- Count `{matched, divergent, missing, faked}` — this QUANTIFIES real parity
  (matched / total). That number, not a pixel-%, is the completeness signal.
- Write `docs/superpowers/<surface>-parity-audit.md`: a table
  `severity | item | v1 ref + value | v2 status | v2 evidence` grouped by unit,
  with a counts header + top-issues list. This is the durable fix backlog.

### 4. FIX to zero, then re-audit
Work the punch-list (highest severity first), and **verify each fix by a real
side-by-side render the user can eyeball** — never a self-graded %. A surface is
"done" only when a re-run audit shows `divergent + missing + faked = 0` (deferrals
must be explicit + backlog-logged with a named gate, e.g. "tray EQ bars gated on
the Amp port") — and the user agrees it matches.

## Notes for the orchestrator
- This is read-only of code (it writes only the report doc). NEVER run it
  concurrently with a tree-mutating workflow on the same surface (working-tree
  race). Serialize.
- opus for the auditors + synth — a cheap model rationalizes "plausible" as
  matched. The whole failure mode is laxity; spend the capable model here.
- The pilot workflow script is the template — copy it, swap the v1→v2 file
  mapping in §0, keep the classify rules + render + synth verbatim.
- "matched / total" is reported honestly even when low (taskbar shipped at 54%).
  A port is not a slice; 54% is not done.
