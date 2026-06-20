# ScummVM — launcher no longer clipped by the fixed 640×480 stage

**Shows:** Before/after of the ScummVM launcher at a 1440×900 viewport (dpr 2). ScummVM sizes its launcher window off `window.innerWidth/innerHeight` (720×540 here, bigger on retina laptops), which the old fixed 640×480 stage center-cropped — edges cut off on all four sides. After: the cb-window + stage follow the SDL-driven canvas size, so the whole launcher is visible.
**Area:** js/apps/scummvm/
**Used in:** PR (scummvm display + close-crash fixes) · branch claude/relaxed-dijkstra-9loa1f
**Captured:** 2026-06-12

<table>
  <tr><th>Before (clipped)</th><th>After (window follows canvas)</th></tr>
  <tr>
    <td><img alt="ScummVM launcher clipped on all sides by the fixed stage" src="./scummvm-resize-before.png"></td>
    <td><img alt="ScummVM launcher fully visible, window sized to the canvas" src="./scummvm-resize-after.png"></td>
  </tr>
</table>
