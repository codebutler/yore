# Terminal OSC 8 hyperlink → desktop (Ghostty renderer)

**Shows:** A Ghostty-rendered Terminal printed an OSC 8 hyperlink ("Release notes: example.com/from-the-terminal"). Ctrl-clicking it opened the URL in **Surf** (the in-world browser) — not a real browser tab. Before this change OSC 8 links never resolved on the default Ghostty renderer (stable ghostty-web stubs `getHyperlinkUri` to null), and ghostty's only clickable links (bare-URL auto-detection) went to `window.open`. Now both route through the wrapper's `onLinkActivate` → `onLink` → the desktop URL dispatcher (internal schemes via the dispatcher, http(s) via Surf), matching the xterm renderer. See §6.1 + §22.3 of docs/terminal.md.
**Area:** js/apps/terminal/ (renderer-ghostty.js), vendor/ghostty/ (ghostty-web prerelease bump + patches/ghostty-web@&lt;ver&gt;.patch)
**Used in:** branch claude/terminal-ghostty-renderer-yyz87y
**Captured:** 2026-06-10

![Terminal OSC 8 link Ctrl-clicked, opening the URL in Surf](./osc8-terminal-link.png)
