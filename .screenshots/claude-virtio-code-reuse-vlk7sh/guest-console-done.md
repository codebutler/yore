# Guest console after driving the host services

**Shows:** The guest transcript — static IP, /Ctl CLIPSET via socat, `mount -t 9p -o trans=tcp,port=564` of pc's VFS, file write + read-back, and `OPEN calc` — with the Calculator window (opened BY the guest) composited on top.
**Area:** js/vnet/ · js/guest-ctl/ · js/ninep-tcp.js · js/guest-services.js
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-07-08

![Guest console transcript with the guest-launched Calculator](./guest-console-done.png)
