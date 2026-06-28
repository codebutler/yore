# Installer progress — bytes readout + whole-chunk fill

**Shows:** The Setup wizard install page mid-download. Before showed only a
percentage and the chunky bar fed a half-drawn trailing block. After adds a
human-friendly `bytes read / total` readout on the left and snaps the fill to
whole blocks (the bar grows one complete chunk at a time; the `%` label still
tracks the true progress).
**Area:** js/apps/installer/ (index.js, template.html, style.css)
**Used in:** PR (branch claude/pc-installer-ui-i5spkv)
**Captured:** 2026-06-28

<table>
  <tr><th>Before</th><th>After</th></tr>
  <tr>
    <td><img src="./progress-before.png" alt="Only 83%, partial trailing block"></td>
    <td><img src="./progress-after.png" alt="2.4 MB / 4.7 MB, whole blocks"></td>
  </tr>
</table>
