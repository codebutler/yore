# Buzz scripting on the Wren stdlib + Bus

**Shows:** Buzz Console with the five seed scripts loaded plus a demo script on the new architecture — `Chat.on("text")` / `Chat.on("join", "lobby")` handlers fired by `buzz.*` bus events (payload-carried chan/nick/text, channel pattern filter working) and a `/hello` alias run with payload-carried args.
**Area:** js/apps/buzz/scripts/, js/wren/bus-bridge.js
**Used in:** PR #166 · commit 49c9443b
**Captured:** 2026-06-11

![Buzz Console showing scripts running on the stdlib + Bus architecture](./buzz-scripts-bus-console.png)
