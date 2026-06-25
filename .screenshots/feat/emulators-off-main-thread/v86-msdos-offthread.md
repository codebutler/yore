# Off-thread v86 — MS-DOS 6.22 booted in a worker

**Shows:** MS-DOS 6.22 booted to a `C:\>` prompt (autoexec ran SMARTDRV, CuteMouse, DOSidle, MSCDEX). The entire x86 emulator core + VGA compositing run in a Web Worker; the main thread only blits the ImageBitmap frames. The async hard-disk image streams from i.copy.sh via range-XHR inside the worker.
**Area:** js/apps/machines/backends/ (v86 backend → off-main-thread worker)
**Used in:** PR (off-main-thread v86, #280) · commit pending
**Captured:** 2026-06-24

![MS-DOS 6.22 booted off the main thread in v86](./v86-msdos-offthread.png)
