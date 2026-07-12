# TCP/IP panel — tap-pool exhaustion surfaced

**Shows:** 9 guest ports on the 8-slot tap pool (#434): the Status list shows
every port and the status bar reads "9 ports, 0 leases, 1 waiting for a slot";
the queued port attaches automatically when a slot frees.
**Area:** js/vnet/index.js + js/apps/settings-network/
**Used in:** PR #478 · commit 6bd8eb79
**Captured:** 2026-07-12

![TCP/IP panel with a port waiting for a slot](./tcpip-waiting.png)
