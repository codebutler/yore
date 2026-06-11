# DOSBox — persistent C: backed by /Home/Library/DOS

**Shows:** Files placed in the VFS folder `/Home/Library/DOS` (here
`AUTOEXEC.BAT` + `README.TXT`) are seeded onto the C: drive at launch —
`DIR` lists them. Anything DOS writes/deletes/renames is mirrored back to
that folder in real time (event-driven write-through via the emscripten
`FS.trackingDelegate`), so saves and created files persist across
relaunch. The `DEV/HOME/PROC/TMP` dirs are DOSBox/emscripten virtuals,
excluded from the mirror.
**Area:** js/apps/dosbox/ (engine.js trackingDelegate + index.js write-through)
**Used in:** commit 3597f161
**Captured:** 2026-06-10

![DOSBox DIR listing showing AUTOEXEC.BAT and README.TXT seeded from the VFS folder](./dosbox-drive.png)
