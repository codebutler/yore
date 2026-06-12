# Terminal "+" defaults menu — Linux session provider

**Shows:** the Terminal new-tab ("+") right-click defaults menu, before/after the session-provider work. After: the "Default Shell" group is generated from the provider table and gains **Linux** — picking it makes new tabs boot the Linux kernel service on demand (network-style auto-connect).
**Area:** js/apps/terminal/ (PROVIDERS, openWith), js/apps/linux/ (openConsole intent)
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-12

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./newtab-menu-before.png" alt="defaults menu before: ash + JS shell only"></td>
<td><img src="./newtab-menu-after.png" alt="defaults menu after: ash + JS shell + Linux"></td>
</tr>
</table>
