# Terminal: dynamic colors — OSC 11/12 set (Ghostty renderer)

**Shows:** A program-emitted `OSC 11;#2a1038` + `OSC 12;#ff8800` repainting the running Ghostty terminal's background purple and the cursor orange (previously these OSCs were silently dropped by ghostty-vt.wasm). The prompt-mark gutter dot survives at top left.
**Area:** js/apps/terminal/ (term-colors.js, renderer-ghostty.js)
**Used in:** issue #124 · commit 58ef176c
**Captured:** 2026-06-11

![Ghostty terminal with OSC 11-set purple background](./terminal-osc11-demo.png)
