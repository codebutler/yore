# Butler — sdk/gui toolkit port

**Shows:** Butler ported off the classic template.html/style.css/DOM path onto the sdk/gui TypeScript toolkit. Before/after of the companion window (identical PlainTalk-style layout: robot sprite + state label left, reply + chevron input right), the `speak` verb revealing text in the reply area, and the Settings window (Model + Voice-engine pickers, tool-calling + voice toggles).
**Area:** js/apps/butler/ (index.ts + view.ts + store.ts + butler-window.ts + butler-model.ts)
**Used in:** PR (port Butler to sdk/gui) · commit see PR
**Captured:** 2026-07-11

## Before / After (main window)

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./butler-before.png" alt="Classic Butler: robot sprite, Loading label, reply area, chevron input"></td>
<td><img src="./butler-after.png" alt="Toolkit Butler: identical layout on sdk/gui"></td>
</tr>
</table>

## Verb-driven speech + Settings

<table>
<tr><th>speak() verb</th><th>Settings window</th></tr>
<tr>
<td><img src="./butler-speak.png" alt="The speak verb revealing text in the reply area"></td>
<td><img src="./butler-settings.png" alt="Settings: Model + Voice-engine selects, tool-calling + voice checkboxes, Done"></td>
</tr>
</table>
