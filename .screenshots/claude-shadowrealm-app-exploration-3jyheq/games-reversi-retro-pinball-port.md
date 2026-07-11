# Games cluster (#76): reversi + retro + pinball ported to the sdk/gui toolkit

**Shows:** Before (classic template.html/style.css) vs after (sdk/gui toolkit, TypeScript) for the three games — pixel-identical chrome + surface.
**Area:** js/apps/reversi/, js/apps/retro/, js/apps/pinball/ (+ sdk/gui/toolkit.ts MenuButton)
**Used in:** epic #420 games cluster · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-07-11

## Reversi (DOM board behind a `.hostEl()` driver; pure rules in reversi-model.ts, bun-tested)

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./reversi-before.png" alt="Reversi before" width="340"></td>
<td><img src="./reversi-after.png" alt="Reversi after" width="340"></td>
</tr>
</table>

## Retro (menubar widgets via new MenuButton; stage/iframe/postMessage behind a `.hostEl()` driver)

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./retro-before.png" alt="Retro before" width="340"></td>
<td><img src="./retro-after.png" alt="Retro after" width="340"></td>
</tr>
</table>

## Pinball (canvas + rAF physics + input behind an `any`-typed `.hostEl()` driver)

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./pinball-before.png" alt="Pinball before" width="200"></td>
<td><img src="./pinball-after.png" alt="Pinball after" width="200"></td>
</tr>
</table>
