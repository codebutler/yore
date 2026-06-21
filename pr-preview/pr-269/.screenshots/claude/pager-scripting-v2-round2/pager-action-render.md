# Pager action message (mIRC /me) rendering

**Shows:** A room window with a normal message (`tester: hey everyone`) followed by an action message rendered as `* tester waves at the room` in italic — sent via the composer's `/me` command / a script's `Chat.action`, carried on the wire as `body.action: true`.
**Area:** js/apps/pager/ (chat-room-view, rooms, style.css)
**Used in:** PR #269 · commit TBD
**Captured:** 2026-06-21

![Room window showing a normal line and an italic action line](./pager-action-render.png)
