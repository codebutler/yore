# Amp toolkit-port regressions: button borders + compact scrollbars

**Shows:** Before/after of the two visual regressions from the Amp toolkit port (#463) — transport/toggle buttons rendered borderless (the `icon`-attribute ToolButton mode maps to the borderless `.cb-toolbar-btn--icon` face), and the playlist/companion scrollbars regressed from the classic 10px compact size to the default 16px (the `:host ::-webkit-scrollbar` block was dropped from the ported body sheet).
**Area:** js/apps/amp/ (view.ts, amp-window.ts)
**Used in:** PR #473 · commit 116e4cf2
**Captured:** 2026-07-12

Scrollbar painted width measured headed under xvfb (headless shell never paints custom scrollbars): before 16px → after 10px.

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img alt="Controls window, borderless transport buttons" src="./before-controls.png"></td>
<td><img alt="Controls window, bordered transport buttons" src="./after-controls.png"></td>
</tr>
<tr>
<td><img alt="Playlist with 16px default scrollbar" src="./before-playlist.png"></td>
<td><img alt="Playlist with 10px compact scrollbar" src="./after-playlist.png"></td>
</tr>
</table>

## Follow-up: SQ button clipped

The volume row (mute + VZ/PL/SQ) was ported as full ToolButton faces (14px font, 3px 10px padding, minW 28) — the classic row used `.cb-mini-btn` (11px, 2px 6px, min-width 0), so the wider buttons overflowed the lead window and clipped SQ. Restored the mini metrics + the `--toggle` dim (0.55 when the panel is closed).

![Controls with mini volume-row buttons, SQ fully visible](./after2-controls.png)
