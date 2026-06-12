# DOSBox — live inbound VFS sync (#115)

**Shows:** A running DOS session's `DIR` listing `README.TXT` and the `GAME`
folder, both dropped into `/Home/Library/DOS` via the VFS *while the session
was running* — no reboot. The automatic "Drive cache cleared." line above the
prompt is the queued `rescan` the inbound sync issues after applying changes.
**Area:** js/apps/dosbox/ (engine.js inbound helpers, index.js vfs.subscribe mirror)
**Used in:** issue #115 · commit (this branch)
**Captured:** 2026-06-11

![DOSBox DIR showing files added externally during the live session](./dosbox-live-sync.png)
