# Terminal "+" menus — session providers (PC Shell / Linux)

**Shows:** the Terminal new-tab ("+") button's two menus after the session-provider work. Left-click opens the new-tab menu (PC Shell / Linux — the legacy JS shell is right-click-only); right-click opens the defaults menu (renderer + default shell radios, relabeled from "ash (sh.wasm)" / "JS shell" to "PC Shell" / "JS shell (legacy)" / "Linux").
**Area:** js/apps/terminal/ (PROVIDERS, new-tab menu, openWith), js/apps/linux/ (openConsole intent)
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-12

## Left-click — new-tab menu (new UI)

![new-tab menu: PC Shell / Linux](./newtab-click-menu.png)

## Right-click — defaults menu (before/after)

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./newtab-menu-before.png" alt="defaults menu before: ash (sh.wasm) + JS shell"></td>
<td><img src="./newtab-menu-after.png" alt="defaults menu after: PC Shell + JS shell (legacy) + Linux"></td>
</tr>
</table>
