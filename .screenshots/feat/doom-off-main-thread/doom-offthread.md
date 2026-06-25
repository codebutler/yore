# Off-thread DOOM (PROXY_TO_PTHREAD)

**Shows:** DOOM running with its game simulation on a worker pthread
(`-sPROXY_TO_PTHREAD`), rendering full-size into the cb-window canvas. Left:
gameplay (3D viewport + HUD). Right: a fresh launch after open→quit→open
(relaunch works cleanly — the MODULARIZE rework). Main-thread worst rAF gap
while DOOM runs is ~20ms.
**Area:** js/apps/doom/ + vendor/doom/ (off-the-main-thread build, #280)
**Used in:** PR (off-thread DOOM, #280) · commit pending
**Captured:** 2026-06-25

<table>
<tr>
<td><strong>Gameplay (off-thread)</strong><br><img src="./doom-offthread-gameplay.png" width="380" alt="DOOM gameplay rendering off the main thread"></td>
<td><strong>After open→quit→reopen</strong><br><img src="./doom-offthread-relaunch.png" width="380" alt="DOOM rendering after relaunch"></td>
</tr>
</table>
