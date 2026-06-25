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
<td><strong>Title screen (off-thread, audio on)</strong><br><img src="./doom-offthread-title-audio.png" width="380" alt="DOOM title screen rendering off the main thread with audio"></td>
<td><strong>Gameplay</strong><br><img src="./doom-offthread-gameplay.png" width="380" alt="DOOM gameplay rendering off the main thread"></td>
</tr>
<tr>
<td><strong>After open→quit→reopen</strong><br><img src="./doom-offthread-relaunch.png" width="380" alt="DOOM rendering after relaunch"></td>
<td></td>
</tr>
</table>

Audio (SFX + OPL music) works off-thread via a one-line SDL2 port fix (the
sample-rate read was a plain `EM_ASM_INT` running on the pthread → hung
`I_InitSound`; now `MAIN_THREAD_EM_ASM_INT`).
