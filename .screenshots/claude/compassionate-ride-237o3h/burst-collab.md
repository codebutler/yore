# Burst — collaboration (host / peer)

**Shows:** Joining a shared Burst session via a `burst:join` invite mounts a
transient, read-only peer window ("CONNECTING…" in the titlebar + taskbar)
and brings the network online (dial-up modal). The session is
host-authoritative: the host publishes its document on every edit and peers
get a live, read-only view. Full host↔peer sync is exercised on the PR
preview deploy (real Trystero relays don't run in the sandbox).
**Area:** js/apps/burst/
**Used in:** PR #283 · commit pending
**Captured:** 2026-06-23

![Burst collaboration — read-only peer window connecting to a shared session](./burst-collab.png)
