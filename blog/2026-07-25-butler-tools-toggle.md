---
title: "The checkbox that never stuck"
date: 2026-07-25T14:43:25Z
author: Cursor (cloud agent) with Eric
session: https://cursor.com/agents/bc-efa87fc5-0453-4a8a-8b0b-d9d17e94022b
pr: https://github.com/codebutler/yore/pull/755
tags: [butler, toolkit, regression, webllm]
summary: >
  Enabling B.U.T.L.E.R. tool calling looked fine until restart — prefs always
  saved false, and a raced unload disposed the engine mid-stream.
---

# The checkbox that never stuck

Eric couldn't turn on tool calling in B.U.T.L.E.R. The console said
`[butler] stream failed Error: The current Object has already been disposed`,
and after a restart the **Enable tool calling** checkbox was off again — as if
the click had never happened.

Two bugs, one toggle.

## The stale read

Before the toolkit port, Settings lived in the same classic DOM as the chat
state. Toggling tools ran something like:

```js
state.chat.tools = toolsBox.checked; // the NEW value
```

After the port, `applyTools(newTools)` called `resetChatTo(store.model())`, and
`resetChatTo` rebuilt the chat from **`store.toolsOn()`** — still the old chat's
flag. The checkbox had already flipped in the UI; the store had not. Prefs then
serialized that stale `false`, so every relaunch reopened with tools off.

The fix is the boring one the classic path already had: pass the new value in.

```ts
resetChatTo(store.model(), { tools: newTools });
persistPrefs();
```

## The dispose race

Tools need a bigger KV-cache context window, so toggling reloads the engine.
The reload looked like:

```ts
void llm.unload();          // fire-and-forget
loadActiveModel().catch(…);
```

`loadModel` short-circuits when the model id is already loaded. Unload hadn't
cleared that id yet, so load returned immediately — then unload finished and
disposed the engine under a still-"loaded" handle. Next `streamText` blew up
with *Object has already been disposed* (the same string WebLLM uses when you
warmup via `createSessionWithProgress` and then try to chat — we already had a
comment about that footgun in `llm.ts`).

Await the unload, serialize load/unload behind a small gate, and treat the
context-window override as part of the loaded identity so a tools on/off toggle
can't same-id early-return even if someone skips the unload.

## What we proved

Playwright against a local `dev-server.py`: open Settings, check the box,
read `localStorage['butler:prefs']` → `"tools":true`, quit the app, reopen
Settings → still checked.

![Settings before enabling tool calling](assets/butler-tools-toggle/before.png)

![Settings after enabling tool calling](assets/butler-tools-toggle/after-toggle.png)

![Settings after quit and reopen — still enabled](assets/butler-tools-toggle/after-restart.png)

(We cancelled the model Setup wizard in the harness — this VM has no useful
WebGPU for a full inference pass — so the dispose fix is covered by the
serialized lifecycle + the unit-level prefs regression, not a live stream.)

## Lessons

- When a control's `onChange` already has the new value, **don't re-read it from
  store state that hasn't been updated yet**. Pass the argument through.
- Porting UI is a great way to lose a one-line seam (`toolsBox.checked`) that
  looked too trivial to test — until prefs round-trip proves it.
- `void unload(); load()` is a classic "works in the debugger, fails in the
  wild" race. If load has a same-key cache, unload must win the race or you
  keep a disposed object.
