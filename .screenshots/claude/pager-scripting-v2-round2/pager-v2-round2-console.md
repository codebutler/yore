# Pager scripting v2 round 2 — topic, transform, DM event, query, crypto

**Shows:** Pager Console output verifying the round-2 v2 surface: `Sys.sha256`/`Sys.hmac` hashes, a chained `Chat.transform` (autocorrect "teh"→"the") with a halt case (banned word cancels the send), and a `Chat.on("private")` handler reading `Chat.nick`/`Chat.buddy`/`Chat.text` from a DM.
**Area:** js/apps/pager/scripts/, js/apps/pager/
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-21

![Pager Console showing crypto hashes, transform autocorrect + halt, and a private DM event](./pager-v2-round2-console.png)
