# Burst — symbols (reusable instances + live master edit)

**Shows:** The isolated symbol-edit mode — double-clicking an instance swaps
the canvas to show just the symbol's children (a 70×50 transparent context)
with an "Editing symbol: Symbol 1" banner + Done. Edits here are written back
to the master on exit, so every placed instance updates live. Symbols are
created from a selection ("Create symbol"), placed from the Symbols panel,
and behave like boxes (move/resize/rotate/effects on the instance).
**Area:** js/apps/burst/
**Used in:** PR #283 · commit pending
**Captured:** 2026-06-23

![Burst symbols — isolated master-edit mode with banner](./burst-symbols.png)
