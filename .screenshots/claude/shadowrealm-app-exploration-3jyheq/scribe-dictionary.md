# Scribe — Dictionary sidebar (SplitView), toolkit port

**Shows:** Scribe with the Dictionary sidebar open (a fixed-width `SplitView` right pane, toggled
by the toolbar button) after typing `System.print("hello from scribe")` — the bracket-match
highlight and caret are visible, matching the classic's focus-return-to-editor behavior when the
panel opens. Byte-identical to the classic build (0 differing pixels).
**Area:** js/apps/scribe/ (view.ts's `dictionaryPaneView` + the new `SplitView` `axis`/`fixedPane`
options in sdk/gui/toolkit.ts)
**Used in:** epic #420 Wave 1a · commit (see PR)
**Captured:** 2026-07-09

![Scribe with the Dictionary sidebar open, showing the Standard Suite verb list](./scribe-dictionary.png)
