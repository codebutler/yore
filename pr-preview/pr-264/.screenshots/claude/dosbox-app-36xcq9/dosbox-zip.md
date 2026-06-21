# DOSBox — extracting a .zip onto C:

**Shows:** Opening `GAME.ZIP` extracts its contents onto the C: drive and
lands at the prompt. `DIR` lists the extracted `GAME.COM`, and running
`GAME` prints "ZIP game runs!" — proving the archive was unpacked onto a
runnable C:.
**Area:** js/apps/dosbox/ (engine.js fs.extract path) + js/file-opener.js
**Used in:** commit 257fd4a6
**Captured:** 2026-06-10

![DOSBox after extracting GAME.ZIP — DIR shows GAME.COM, which runs](./dosbox-zip.png)
