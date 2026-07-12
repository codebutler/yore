# SplitView divider — real CSS `:hover` (PR 1.0a styleRule)

**Shows:** Help app's `SplitView` divider (Contents/article split), cropped
tight around the 1px hairline. Rest (left) vs. a real Playwright `mouse.move`
hover (right), rendered via a `<table>` below. The divider's rest/hover
border color is no longer a JS-composed `.hover()`/`.active()` inline-style
refinement — it's a genuine `&:hover`/`&:active` CSS rule compiled by the new
`styleRule` (`sdk/gui/style-rule.ts`, on vendored stylis) into the shared
toolkit stylesheet. `getComputedStyle` on the divider was byte-identical
before/after this change: rest `border-left: 1px solid rgba(40, 60, 120,
0.18)` → hover `rgba(40, 70, 140, 0.6)`, reverting on mouse-out.
**Area:** sdk/gui/style-rule.ts, sdk/gui/toolkit.ts (SplitView)
**Used in:** shell-migration epic, PR 1.0a (styleRule + stylis)
**Captured:** 2026-07-12

<table>
<tr><th>Rest</th><th>Hover</th></tr>
<tr>
<td><img src="./splitview-divider-rest.png" alt="Divider at rest — faint 1px fg line" width="120"></td>
<td><img src="./splitview-divider-hover.png" alt="Divider hovered — accent-blue 1px line" width="120"></td>
</tr>
</table>
