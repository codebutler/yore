# Desktop after the guest-services E2E

**Shows:** The full pc desktop: the "E2E Buildroot" Machines window (guest transcript visible) and the Calculator window launched from inside the guest via `printf 'OPEN 4\ncalc' | socat - TCP:10.0.2.1:1024`.
**Area:** js/vnet/ · js/guest-ctl/ · js/ninep-tcp.js · js/guest-services.js
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-07-08

![pc desktop with the VM window and guest-launched Calculator](./desktop-done.png)
