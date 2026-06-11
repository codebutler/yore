# ash tab — concurrent streaming pipelines (M5)

**Shows:** before/after of `yes | head -n 3` in the ash (sh.wasm) terminal tab. Before, the serial pipeline buffered stage output so `yes` never finished and the command hung forever (8s in, still no output). After, all stages run concurrently with async pipe queues: `yes | head -n 3` prints three `y` lines and returns to the prompt, plus `seq 1 5 | head -n 2`, the 3-stage `seq 1 10 | head -n 5 | wc -l`, and a live prompt afterward.
**Area:** js/apps/terminal/sh-session.js (spawnPipeline)
**Used in:** PR #167 · commit fc17dcf6
**Captured:** 2026-06-11

<table>
<tr><th>Before (hangs)</th><th>After (streams + exits)</th></tr>
<tr>
<td><img src="./ash-pipelines-before.png" alt="yes | head -n 3 hung with no output"></td>
<td><img src="./ash-pipelines-after.png" alt="pipelines complete and prompt returns"></td>
</tr>
</table>
