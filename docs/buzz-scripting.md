# Buzz scripting — design + mIRC API reference

Design for adding mIRC-style scripting to the Buzz chat app, using the existing Wren integration. Users drop `.wren` files into a known folder; those scripts react to chat events and add custom `/commands` to channel composers.

## Contents

1. [Goals & non-goals](#1-goals--non-goals)
2. [User model](#2-user-model)
3. [Architecture](#3-architecture)
4. [Scripting API (Wren prelude)](#4-scripting-api-wren-prelude)
5. [Bridge design](#5-bridge-design)
6. [Event model](#6-event-model)
7. [Alias model](#7-alias-model)
8. [Lifecycle](#8-lifecycle)
9. [UI surfaces](#9-ui-surfaces)
10. [Error handling](#10-error-handling)
11. [Security boundary](#11-security-boundary)
12. [File layout](#12-file-layout)
13. [Seed scripts](#13-seed-scripts)
14. [Build order](#14-build-order)
15. [Open questions / v2](#15-open-questions--v2)
16. [mIRC API mapping](#16-mirc-api-mapping)

---

## 1. Goals & non-goals

### Goals

- Make the app feel alive — let users add `/slap`, `/roll`, auto-greets, highlight rules without touching Buzz' source.
- Preserve the mIRC feel: lightweight scripts, identifier-style API (`Chat.nick`, `Chat.chan`), event handlers, aliases.
- Stay inside the existing Wren bridge (one-string-in / one-string-out via `Host.call`). No bridge changes.
- Per-script isolation: a crashing script never takes Buzz down.

### Non-goals (v1)

- **No raw network/HTTP from scripts.** Footgun, no convincing use case yet.
- **No VFS write access from scripts.** State persistence is mediated through `Storage` only.
- **No custom dialogs/popups/widgets.** mIRC's `/dialog` UI builder is famous but a huge surface — skip until something demands it.
- **No script-to-script messaging.** Each script is its own world.
- **No remote `.wren` import / loading from URLs.** Local files only. Sharing happens by sending a file, not by side-loading.
- **No CPU/memory budgeting.** Wren VMs don't preempt; we accept the risk for v1 and add budgeting only if it bites.
- **No script signing / trust prompts.** Local-only means the user already trusts what they dropped in.

## 2. User model

A user opens Filer, navigates to `/Home/Library/buzz/Scripts/`, and finds a small collection of `.wren` files seeded on first launch. They can:

- Open one in the Text editor, modify it, save — Buzz hot-reloads it (or the user clicks "Reload Scripts" from the menu).
- Drop a new `.wren` file into the folder — Buzz picks it up on next reload.
- Delete a file — Buzz drops the script on next reload.
- Right-click in the folder → "New Wren Script" → blank file with a starter comment.

In any channel window, typing `/slap eric<Enter>` triggers the slap alias defined by `slap.wren` — the alias runs, no message is sent verbatim.

A **Scripts** menu on the Buzz buddy-list window provides discoverability.

A **Buzz Console** window shows script `print` output and error tracebacks.

## 3. Architecture

```
┌─────────────────────┐
│  chat events        │  rooms.js onRoomEvent → ...
│  composer input     │  chat-room-view send hook → ...
└──────────┬──────────┘
           ↓
┌─────────────────────┐
│  scripts/index.js   │  Registry: Map<path, Script>
│  - scan dir         │  - subscribes to chat events
│  - load/dispose     │  - intercepts /aliases
│  - dispatch         │  - fans out to scripts
└──────────┬──────────┘
           ↓
┌─────────────────────┐
│  scripts/runtime.js │  Per-script: { vm, handlers[], aliases{}, fire(), runAlias() }
│  - per-script VM    │  Each Script owns its Wren VM + its host method table.
└──────────┬──────────┘
           ↓
┌─────────────────────┐
│  Wren VM (per file) │  Prelude (Chat/Sys/Storage classes) + user source
└─────────────────────┘
```

### Key data flow — text message arrives from peer

1. `rooms.js` fires its existing `onRoomEvent("message", evt)`.
2. `scripts/index.js` listener sees it, sets `currentEvent = {chan, nick, text, ...}` on the host side.
3. For each loaded script, calls `script.fire("text")` → `vm.interpret('Chat.__fire("text")')`.
4. Wren's `Chat.__fire` walks its `__handlers` list, calls any block registered for `text`.
5. Inside the block, `Chat.chan` / `Chat.nick` / `Chat.text` call back via `Host.call` — host returns fields from `currentEvent`.
6. Clear `currentEvent` after.

### Key data flow — user types `/slap eric` in composer

1. `chat-room-view` send hook checks the leading slash; consults the alias registry across all loaded scripts.
2. Matched script: host sets `currentAlias = { chan, args: ["eric"] }`, calls `script.runAlias("slap")` → `vm.interpret('Chat.__runAlias("slap")')`.
3. Wren's `Chat.__runAlias` looks up `__aliases["slap"]` and calls it.
4. Block calls `Chat.action(Chat.chan, "...")` which routes through `Host.call("action", ...)` → existing `sendChatMessage`.
5. Original `/slap eric` line is *not* sent.

If no script claims the alias, the leading-slash message goes out verbatim (preserves current behavior — `/slap` in an unscripted channel becomes regular text).

## 4. Scripting API (Wren prelude)

The prelude is Buzz's own Wren module, `"buzz"`, defining the `Chat`, `Sys` and `Storage` classes. Every script VM has it beside the Desktop Library, and a script imports what it uses: `import "buzz" for Chat, Sys`. (Its `Chat` is Buzz's, not the Desktop Library's `net/chat` one; the import says which.) The Wren editors read the same module, so Scribe completes and types a Buzz script. A script that uses a class without importing it gets a console line naming the import to add. mIRC-identifier style: fields are zero-arg methods that read "current event" state.

### `Chat` — chat actions, events, identifiers

| Surface | Description |
|---|---|
| `Chat.msg(chan, text)` | Send a chat message to `chan`. |
| `Chat.action(chan, text)` | Send a `/me`-style action. |
| `Chat.echo(chan, text)` | Show a local-only line in `chan` (not sent to peers). |
| `Chat.me` | Your own screen name. |
| `Chat.chan` | The channel of the event, alias or transform that runs now; empty in a timer. |
| `Chat.nick` | The sender's screen name (events only). |
| `Chat.text` | The full message text (text/action events). |
| `Chat.isOwner` | True if the sender is the room owner. |
| `Chat.arg(i)` | The i-th arg of the firing alias (string, "" if absent). |
| `Chat.argCount` | Number of alias args. |
| `Chat.on(event, fn)` | Register a handler for `event` ("text", "action", "join", "part", "input"), all channels. |
| `Chat.on(event, pattern, fn)` | Same, filtered to a channel slug or "*". |
| `Chat.alias(name, fn)` | Register `/name` as an alias. |
| `Chat.channels` | List of currently-joined channel slugs (host returns CSV, prelude splits). |

### `Sys` — system utilities

| Surface | Description |
|---|---|
| `Sys.random(min, max)` | Inclusive random integer. |
| `Sys.print(s)` | Append `s` to the Buzz Console (with script-name prefix). |
| `Sys.now` | Wall-clock ms (uses `sdk/std/time.ts` so tests can mock). |
| `Sys.time` | Current time as `hh:mm:ss`. |
| `Sys.date` | Current date as `YYYY-MM-DD`. |
| `Sys.beep` | Play the system beep sound. |

### `Chat.flash` — window-level UI hint

| Surface | Description |
|---|---|
| `Chat.flash(chan)` | Flash the channel window's taskbar entry (or tray icon if window's closed). (It was `Win.flash`; the stdlib's window class is `AppWindow` now.) For a toast, `import "system/notify" for Notify` and call `Notify.show(text)`. |

### `Storage` — per-script persistence (v2, shipped)

Per-script key/value store backed by one localStorage blob per script
(`yore.buzz.storage.<filename>`). Values are anything JSON can round-trip;
`get` returns `null` for a missing key. Capped at 64 KB serialized per script.

| Surface | Description |
|---|---|
| `Storage.get(key)` | Read a value (or `null`). |
| `Storage.set(key, value)` | Persist a JSON-serializable value. |
| `Storage.del(key)` | Remove a key. |
| `Storage.keys` | List of stored keys. |

### `Sys` timers (v2, shipped)

| Surface | Description |
|---|---|
| `Sys.timer(ms, fn)` | Fire `fn` once after `ms`; returns a timer id (`0` = refused). |
| `Sys.repeat(ms, fn)` | Fire `fn` every `ms` until cancelled; returns a timer id. |
| `Sys.everyMinute(fn)` | Sugar for `Sys.repeat(60000, fn)`. |
| `Sys.cancel(id)` | Cancel a scheduled timer. |

Intervals are clamped to a 50 ms floor and a script may hold at most 25 timers
at once; all of a script's timers are cleared when it's disabled/reloaded/quit.

### Topic, DMs, transform, query, crypto (v2, shipped)

| Surface | Description |
|---|---|
| `Chat.topic` | Topic of the current channel (or `null`). |
| `Chat.setTopic(text)` | Set the current channel's topic (owner/op only). |
| `Chat.on("private", fn)` | A direct message (IM) arrived. `Chat.nick`/`Chat.text` carry the sender + body; `Chat.buddy` is the sender's stable pubkey. `Chat.chan` is empty. |
| `Chat.buddy` | Sender pubkey inside a `private` handler. |
| `Chat.query(nick)` | Open an IM window with the peer whose screen name matches `nick`. |
| `Chat.transform(fn)` | Rewrite the local user's outgoing text. `fn` receives the text and returns the replacement; returning `null` cancels the send (mIRC `/halt`). Transforms from all scripts chain in load order. Applies only to user-typed, non-alias sends — never to `Chat.msg` from scripts. |
| `Sys.sha256(s)` | Hex SHA-256 of `s`. |
| `Sys.hmac(key, msg)` | Hex HMAC-SHA-256 of `msg` under `key`. |

### Actions (v2, shipped)

`/me <text>` in the composer (or `Chat.action(chan, text)` from a script) sends an action: a normal message carrying `body.action: true`. Receivers render it as "* name text" and fire `Chat.on("action")` instead of `text`. This completes the v2 roadmap.

## 5. Bridge design

The Wren↔JS bridge is the existing one: `Host.call(name, arg) → string` (foreign function in `vendor/wren/wren_host.c`, wrapped by `sdk/wren/index.ts`). No changes to the bridge for v1.

**Identifier pattern.** Event payloads never cross the bridge as objects. Before dispatching an event, the host stashes the current event in a JS-side variable. `Chat.nick` / `Chat.chan` / `Chat.text` / `Chat.arg(i)` are individual `Host.call` getters that read from that stash. After dispatch, the stash is cleared. Same pattern mIRC uses with `$nick`/`$chan`/`$1`.

**Block storage.** Wren blocks (closures registered via `Chat.on` / `Chat.alias`) can't cross the bridge — JS has no way to invoke a raw Wren closure. Instead, blocks are stored Wren-side in class-level structures (`__handlers` list, `__aliases` map). The host fires events by calling `vm.interpret('Chat.__fire("text")')`; the Wren-side method does the dispatch.

**Concurrency.** The Wren wrapper already serializes `interpret()` calls (the asyncify chain). Multiple events arriving in quick succession queue naturally; no manual locking.

## 6. Event model

Events that fire today:

| Event | Source | When |
|---|---|---|
| `text` | `rooms.js` message handler | Peer sends a chat message. **Does not fire for own messages.** |
| `join` | `rooms.js` presence | Peer joins. **Does not fire for own joins.** |
| `part` | same | Peer leaves. **Does not fire for own.** |
| `input` | composer send hook (`emitInput`) | Local user sent a line. Fires **before** the message goes out, alias lines included. *(v2, shipped.)* |
| `action` | `rooms.js` message handler | Peer sent a `/me` action (`body.action` flag). **Does not fire for own.** *(v2, shipped.)* |
| `private` | `index.js` `recvIm` | A direct message arrived. `Chat.buddy` is the sender pubkey, `Chat.chan` is empty. *(v2, shipped.)* |

Actions ride the normal message wire with a `body.action: true` flag, sent via the composer's `/me <text>` command or a script's `Chat.action`; receivers render them as "* name text" and fire `action` instead of `text`.

Default "don't fire for own" matches mIRC convention and prevents the trivial echo loop (`Chat.on("text") { Chat.msg(Chat.chan, Chat.text) }`).

Pattern matching on the second `on()` argument: `"*"` matches every channel, anything else is exact slug match. No globs in v1. Patterns are evaluated host-side before re-entering Wren.

Handler ordering: insertion order, all matching handlers fire for a given event. An exception in one handler doesn't stop the next.

## 7. Alias model

`Chat.alias(name, fn)` registers `/name` as an alias.

**Resolution.** When the user types `/foo args...` in a channel composer:

1. Composer send hook splits the line: name = "foo", args = the rest tokenized by whitespace (quoted strings preserved).
2. The host consults the alias registry: `aliases: Map<name, scriptInstance>`.
3. First-registered wins.
4. If matched: host stashes `currentAlias`, calls `script.runAlias(name)`, original line is not sent.
5. If no match: line goes out as a regular chat message (current behavior).

**Reserved names.** `msg`, `me`, `action`, `join`, `part`, `topic`, `nick`, `query`, `clear`, `quit`. These are existing or planned built-ins; `Chat.alias` rejects them at registration time and logs to console.

**Arg parsing.** Simple whitespace split, with double-quoted strings as single args. `Chat.arg(0)` is the first arg (not the alias name). `Chat.argCount` is the count. `Chat.arg(99)` returns `""` (no out-of-bounds error).

## 8. Lifecycle

**Load order:**

1. On Buzz launch: scripts module reads `/Home/Library/buzz/Scripts/*.wren` from VFS.
2. A script that is not a starter one, was not written on this computer and has no **Always** waits (`mayStart` in `sdk/system/scripting.ts`): it is not run, and the console says so. Ticking it in the menu asks. The answer is kept by the script's text.
3. For each file that may run: `createVM` (with the `"buzz"` module) → `interpret(userSource)`. Errors go to console; the script may still be "loaded" with partial registration if it errored mid-source.
4. Scripts module subscribes to `rooms.js` events once (one bus subscription regardless of script count).
5. Composer send hook installed once (intercept point in `chat-room-view`).

**Reload:**

User clicks "Reload Scripts" or saves a `.wren` file (if we add a VFS watcher):

1. Dispose all current VMs (calls `vm.dispose()`).
2. Clear handler/alias registries.
3. Re-scan dir and rebuild.

**Disable individual script:**

Click the menu item to uncheck:

1. Dispose that script's VM.
2. Remove its entries from handler/alias registries.
3. Remember the disabled state in localStorage (`yore.buzz.disabledScripts`) by the file's name and its text, so it stays off across reloads.

**Buzz quit:**

`onQuit` disposes every VM and tears down subscriptions. Console window closes.

## 9. UI surfaces

### Scripts menu (on buddy-list window titlebar)

Top-level "Scripts" menu, opens via `openMenu` from `sdk/gui/menu.ts`. Built dynamically from the registry on every open.

```
Show Console
Reload Scripts
Open Scripts Folder…
─────────────────
✓ slap.wren
✓ dice.wren
✓ 8ball.wren
✓ greet.wren
✓ highlight.wren
```

- "Open Scripts Folder…" calls `loadAppModule("filer")` then opens at the script dir.
- A script with a compile/load error gets `(error)` postfix in red and clicking it focuses the console.

### Buzz Console window

Singleton yore-window mounted with `singleton: true`, `name: "Console"`, app `buzz`. Body is an append-only scrollable `<pre>` with monospace VT323. Lines:

```
[12:04:33] [slap.wren] (loaded)
[12:04:51] [dice.wren] eric rolled 2d6: 9
[12:05:12] [highlight.wren] ERROR: Chat.text is null
                              at highlight.wren line 3
```

Toolbar (`<yore-toolbar>`): **Clear**, **Reload Scripts**.
Statusbar (`<yore-statusbar>`): "5 scripts loaded · 1 error".

Auto-opens on first error per session, not after.

## 10. Error handling

| Failure | What happens |
|---|---|
| Compile error on load | `onError` logs file + line to console. Script marked `error` in menu. No handlers/aliases registered. Other scripts unaffected. |
| Runtime error in handler | The single `vm.interpret('Chat.__fire(...)')` call rejects. Console gets it. The remaining handlers of *other* scripts still run (each is a separate interpret call). Within the same script, handlers after the throwing one in the same dispatch don't run (Wren-side fan-out is sequential), but the script stays loaded and the *next* event fires fresh. |
| Runtime error in alias | Same — the alias call's interpret rejects, console logs, the user's typed line is not sent verbatim (it was already consumed). User sees a console note. |
| Infinite loop in script | Not handled in v1. Wren is cooperative — a runaway `while (true) {}` blocks the VM forever. The script's events will queue up but eventually be dropped. Add a budgeted execution if it becomes a problem. |

The first error per session also flashes the Buzz tray icon (using existing `yore-tray-icon[attention]` pattern).

## 11. Security boundary

Scripts run in an isolated Wren VM. Their only path to the outside world is `Host.call`, and host methods are an explicit allowlist defined in `runtime.js`. There is no `eval`, no DOM access, no fetch, no VFS write, no IndexedDB.

What scripts *can* do:
- Send chat messages and actions to channels the user has joined.
- Read sender/text/channel for events fired to them.
- Read the joined-channel list and own screen name.
- Play the system beep, flash a window, show a small toast.
- Print to the console.

What scripts *cannot* do (v1):
- Send messages to channels the user hasn't joined.
- Read past messages / scrollback.
- Read or write any file.
- Make HTTP requests.
- Change identity/presence/status.
- Open/close other apps.

Rate limiting: outbound `Chat.msg` is rate-limited to ~1 msg/sec per script (silently dropped past that) to prevent script-driven flood-kicks.

## 12. File layout

### New files

- `apps/buzz/scripts/index.ts` — registry, scan/load/dispatch
- `apps/buzz/scripts/runtime.ts` — per-script VM wrapper, host method table
- `apps/buzz/scripts/prelude.ts` — exports the Wren prelude as a string
- `apps/buzz/scripts/console.ts` — Console yore-window
- `apps/buzz/scripts/menu.ts` — Scripts menu builder

### Modified

- `apps/buzz/index.ts` — call `scripts.init()` on app start, `scripts.dispose()` in onQuit
- `apps/buzz/chat-room-view.ts` — composer send hook calls `scripts.maybeRunAlias()` before falling through to `sendChatMessage`; emit `input` event to scripts before sending
- `apps/buzz/rooms.ts` — emit text/action/join/part events through scripts module (or scripts module subscribes via the existing bus topic)
- `apps/buzz/buddy-list-view.ts` — add Scripts menu to titlebar

### Seed data

- `js/apps/buzz/scripts/seed/slap.wren`
- `js/apps/buzz/scripts/seed/dice.wren`
- `js/apps/buzz/scripts/seed/8ball.wren`
- `js/apps/buzz/scripts/seed/greet.wren`
- `js/apps/buzz/scripts/seed/highlight.wren`

On first launch, if `/Home/Library/buzz/Scripts/` doesn't exist, the init code creates it and writes the seed files. Subsequent launches don't touch existing files (so user edits aren't clobbered).

## 13. Seed scripts

### `slap.wren`
```wren
import "buzz" for Chat

Chat.alias("slap") {
  var target = Chat.arg(0)
  if (target == "") target = "themselves"
  Chat.action(Chat.chan, "slaps %(target) around a bit with a large trout")
}
```

### `dice.wren`
```wren
import "buzz" for Chat, Sys

Chat.alias("roll") {
  var spec = Chat.arg(0)
  if (spec == "") spec = "1d6"
  var parts = spec.split("d")
  var n = Num.fromString(parts[0])
  var sides = Num.fromString(parts[1])
  var total = 0
  for (i in 1..n) total = total + Sys.random(1, sides)
  Chat.msg(Chat.chan, "%(Chat.me) rolled %(spec): %(total)")
}
```

### `8ball.wren`
```wren
import "buzz" for Chat, Sys

var ANSWERS = [
  "It is certain.", "Reply hazy, try again.", "Don't count on it.",
  "Outlook good.", "My sources say no.", "Cannot predict now.",
  "Yes, definitely.", "Very doubtful.", "Concentrate and ask again."
]

Chat.alias("8ball") {
  if (Chat.argCount == 0) {
    Chat.msg(Chat.chan, "ask a question first")
    return
  }
  var pick = ANSWERS[Sys.random(0, ANSWERS.count - 1)]
  Chat.msg(Chat.chan, "[8ball] %(pick)")
}
```

### `greet.wren`
```wren
import "buzz" for Chat

Chat.on("join") {
  Chat.msg(Chat.chan, "welcome, %(Chat.nick)")
}
```

### `highlight.wren`
```wren
import "buzz" for Chat, Sys

Chat.on("text") {
  if (Chat.text.contains(Chat.me)) {
    Chat.flash(Chat.chan)
    Sys.beep()
  }
}
```

(`join`/`text` don't fire for the local user by default, so no `isMe` guards needed.)

## 14. Build order

1. **Prelude + runtime + a minimal host method table.** Just `Chat.msg` and `Sys.print`. Hard-load a single `.wren` file from a hard-coded path. Verify a script can send a message.
2. **Event plumbing.** Add `text`/`join` events from `rooms.js` through to script `__fire`. Wire `Chat.chan`/`Chat.nick`/`Chat.text` getters. Verify `greet.wren` works.
3. **Alias plumbing.** Hook composer send. Wire `Chat.arg`/`Chat.argCount`. Verify `slap.wren` works.
4. **Console window.** `Sys.print` shows up. Error catching writes red lines.
5. **Scan + dispose + reload.** Dir scan, multi-script registry, menu reload action.
6. **Scripts menu.** Build the menu, wire toggles, persist disabled state.
7. **Polish.** Rate-limiting, tray-icon attention on first error, first-launch seed scripts, `Win.flash` and `Sys.beep`.
8. **Type-check + smoke test in headless Playwright** (the project's standard verify loop): launch Buzz, join a test room, type `/slap eric`, confirm the action shows.

Each step is independently testable; commit per step.

## 15. Open questions / v2

### Open

- **Hot reload trigger.** Manual menu button only, or auto-reload when a `.wren` file changes? VFS doesn't currently have a change-event API. Punt to manual for v1; add watcher later if it feels needed.
- **Disabled state scope.** localStorage keys whether disabled state is per-identity or per-device. Probably per-device is fine; revisit if multi-identity becomes a real thing.
- **What's "an action"?** `Chat.action` sends a chat message with an `action: true` flag in the body style. Existing rendering already supports this for `/me` from the composer (worth confirming during build).
- ~~**App naming.**~~ Resolved: the app was renamed to "Buzz" (dir `apps/buzz/`, registry id `buzz`) mid-implementation; this doc has been swept to match.

### v2 ideas

- `Storage.get/set/del` per-script.
- `Sys.timer` / `Sys.everyMinute`.
- `Chat.on("private", fn)` for DMs.
- `Chat.transform(fn)` for outgoing message rewriting.
- `Chat.on("input", "*", fn)` capture all keystrokes pre-send for inline syntax (slash-completion, etc.).
- "Share script" — drag a `.wren` into a chat → recipient gets it as a file attachment with an explicit "Install?" prompt.
- VFS change watcher → auto-reload on save.
- Trivia / channel-log scripts after `Storage` + timers land.
- Crypto helpers (`Sys.sha256`, `Sys.hmac`) — cheap to expose via WebCrypto.

---

## 16. mIRC API mapping

Full mIRC scripting API mapped against the planned Buzz surface. Status values:

- **v1** — directly in the planned v1 surface
- **v2** — explicitly planned for v2
- **fits-but-deferred** — concept maps to our model but not planned
- **n/a (IRC-only)** — IRC-server / protocol concept that doesn't apply to a p2p model
- **n/a (no host capability)** — would need host capabilities we explicitly don't expose
- **n/a (legacy)** — Windows-specific or obsolete
- **n/a (client-only chrome)** — mIRC-specific UI control with no analog

### Notes on "v1" coverage

A large fraction of mIRC's "v1" identifiers/commands come for free because Wren is the scripting language — not because we wrote any host code:

- **Math** (`$abs`, `$sin`, `$cos`, `$log`, `$ceil`, `$floor`, `$sqrt`, `$pi`, `$min`, `$max`, etc.) — Wren `import "math"`.
- **Strings** (`$left`, `$right`, `$mid`, `$len`, `$upper`, `$lower`, `$replace`, `$pos`, `$count`) — Wren `String` methods.
- **Tokens** (`$gettok`, `$puttok`, `$findtok`, `$numtok`, `$sorttok`, `$instok`, `$remtok`, `$reptok`) — Wren `List` from `string.split(...)`.
- **Bitwise** (`$and`, `$or`, `$xor`, `$not`, `$bnot`, `$biton`, `$bitoff`, `$base`, `$longip`) — Wren `Num` operators.
- **Control flow** (`/if`, `/while`, `/var`, `/return`, `$iif`, `$true`, `$false`, `$null`, `$calc`, `$eval`) — Wren's language.
- **Concat / line continuation** (`$+`, `$&`) — Wren string interpolation.

The actual host API we write for v1 is much smaller: chat-specific identifiers, event/alias registration, outbound chat, plus `Sys.random/now/time/date/beep`, `Sys.print`, and `Win.flash`.

### Commands

| Command | Description | Status |
|---|---|---|
| /abook | Opens the address book dialog | n/a (client-only chrome) |
| /ajinvite | Toggles auto-join on channel invite | n/a (IRC-only) |
| /alias | Create, modify, or remove an alias | v1 |
| /ame | Send action message to all joined channels | fits-but-deferred |
| /amsg | Send message to all joined channels | fits-but-deferred |
| /anick | Set your alternate nickname | n/a (IRC-only) |
| /aop | Manage auto-op list | n/a (IRC-only) |
| /auser | Add a user to the remote users list | n/a (IRC-only) |
| /autojoin | Manage auto-join channels | fits-but-deferred |
| /avoice | Manage auto-voice list | n/a (IRC-only) |
| /away | Set away status with message | n/a (IRC-only) |
| /background | Set window background image | n/a (client-only chrome) |
| /ban | Ban a user from a channel | n/a (IRC-only) |
| /bcopy | Copy bytes between binary variables | n/a (no host capability) |
| /beep | Produce an audible beep | v1 |
| /bigfloat | Toggle big float math precision | n/a (no host capability) |
| /bread | Read bytes from a file into binvar | n/a (no host capability) |
| /breplace | Replace bytes in a binary variable | n/a (no host capability) |
| /bset | Set bytes in a binary variable | n/a (no host capability) |
| /btrunc | Truncate file to specified length | n/a (no host capability) |
| /bunset | Free a binary variable | n/a (no host capability) |
| /bwrite | Write bytes to a file | n/a (no host capability) |
| /channel | Open channel manager for current channel | n/a (client-only chrome) |
| /clear | Clear current window buffer | fits-but-deferred |
| /clearall | Clear all window buffers | fits-but-deferred |
| /clipboard | Set or append clipboard text | fits-but-deferred |
| /cline | Set color of line in a custom listbox | n/a (no host capability) |
| /close | Close windows by type or nick | fits-but-deferred |
| /closemsg | Close query window with nickname | fits-but-deferred |
| /color | Configure interface color settings | n/a (client-only chrome) |
| /comclose | Close a COM connection | n/a (no host capability) |
| /comlist | List active COM connections | n/a (no host capability) |
| /comopen | Open a COM connection | n/a (no host capability) |
| /comreg | Register or unregister a COM DLL | n/a (no host capability) |
| /copy | Copy a file on disk | n/a (no host capability) |
| /creq | Set DCC chat request behavior | n/a (no host capability) |
| /ctcp | Send a CTCP request to a user | fits-but-deferred |
| /ctcpreply | Reply to a CTCP request | fits-but-deferred |
| /dcc | Initiate a DCC chat/send/get | n/a (no host capability) |
| /dccserver | Configure DCC server | n/a (no host capability) |
| /dde | Send a DDE transaction | n/a (no host capability) |
| /ddeserver | Toggle DDE server on/off | n/a (no host capability) |
| /debug | Log raw server traffic to file/window | fits-but-deferred |
| /dec | Decrement a variable | v2 |
| /describe | Send action message to channel or nick | v1 |
| /dialog | Open a custom modeless dialog | n/a (no host capability) |
| /did | Modify controls inside a dialog | n/a (no host capability) |
| /didtok | Add tokenized items to dialog control | n/a (no host capability) |
| /disable | Disable a remote group | fits-but-deferred |
| /disconnect | Disconnect from server immediately | n/a (IRC-only) |
| /dlevel | Set default user level | n/a (IRC-only) |
| /dline | Delete line from custom listbox | n/a (no host capability) |
| /dll | Call a function in a DLL | n/a (no host capability) |
| /dns | Resolve a hostname or IP | n/a (no host capability) |
| /donotdisturb | Suppress notifications and alerts | fits-but-deferred |
| /dqwindow | Manage the single message window | n/a (client-only chrome) |
| /drawcopy | Copy region of a picture window | n/a (no host capability) |
| /drawdll | Call DLL for custom drawing | n/a (no host capability) |
| /drawdot | Draw a dot in a picture window | n/a (no host capability) |
| /drawfill | Flood fill an area | n/a (no host capability) |
| /drawline | Draw a line in a picture window | n/a (no host capability) |
| /drawpic | Draw a picture file | n/a (no host capability) |
| /drawrect | Draw a rectangle or ellipse | n/a (no host capability) |
| /drawreplace | Replace colors in a picture window | n/a (no host capability) |
| /drawrot | Rotate part of a picture window | n/a (no host capability) |
| /drawsave | Save picture window to file | n/a (no host capability) |
| /drawscroll | Scroll a picture region | n/a (no host capability) |
| /drawsize | Set picture window canvas size | n/a (no host capability) |
| /drawtext | Draw text on a picture window | n/a (no host capability) |
| /ebeeps | Enable/disable sound notifications | n/a (client-only chrome) |
| /echo | Display text in a window | v1 |
| /editbox | Set text in input editbox | fits-but-deferred |
| /emailaddr | Set email address for connection | n/a (IRC-only) |
| /enable | Enable a remote group | fits-but-deferred |
| /events | Toggle event listening on/off | fits-but-deferred |
| /exit | Quit mIRC application | n/a (client-only chrome) |
| /fclose | Close an open file handle | n/a (no host capability) |
| /filter | Filter lines from file/window matching pattern | n/a (no host capability) |
| /findtext | Find text in current window | fits-but-deferred |
| /finger | Send finger request to a user | n/a (IRC-only) |
| /firewall | Configure firewall/proxy settings | n/a (no host capability) |
| /flash | Flash window/taskbar for attention | v1 |
| /flist | List open file handles | n/a (no host capability) |
| /flood | Configure flood control | n/a (IRC-only) |
| /flush | Flush nickname cache for channel | n/a (IRC-only) |
| /flushini | Force INI file cache sync to disk | n/a (no host capability) |
| /font | Change window font | n/a (client-only chrome) |
| /fopen | Open a file handle by name | n/a (no host capability) |
| /fseek | Seek within an open file | n/a (no host capability) |
| /fserve | Start a DCC fileserver session | n/a (no host capability) |
| /fullname | Set full name used on connect | n/a (IRC-only) |
| /fupdate | Force frame update repaint | n/a (client-only chrome) |
| /fwrite | Write text to an open file | n/a (no host capability) |
| /ghide /gload /gmove /gopts /gplay /gpoint /gqreq /gshow /gsize /gstop /gtalk | MS Agent voice character control | n/a (legacy) |
| /groups | Manage remote script groups | fits-but-deferred |
| /guser | Add user, looking up address | n/a (IRC-only) |
| /hadd /hdec /hdel /hfree /hinc /hload /hmake /hsave | Hash-table operations | n/a (no host capability) |
| /halt | Halt script and default behavior | v1 |
| /haltdef | Halt default behavior only | fits-but-deferred |
| /help | Open help file at topic | n/a (client-only chrome) |
| /hop | Part current channel and join another | fits-but-deferred |
| /ial /ialclear /ialfill /ialmark | Internal address list maintenance | n/a (IRC-only) |
| /identd | Configure identd server | n/a (IRC-only) |
| /if | Conditional execution | v1 (Wren native) |
| /ignore | Ignore a user | fits-but-deferred |
| /iline | Insert line in custom listbox | n/a (no host capability) |
| /inc | Increment a variable | v2 |
| /invite | Invite user to channel | n/a (IRC-only) |
| /iuser | Set info for user in users list | n/a (IRC-only) |
| /join (also /j) | Join a channel | v1 |
| /kick | Kick a user from channel | n/a (IRC-only) |
| /linesep | Insert visual line separator | fits-but-deferred |
| /links | Request server links from network | n/a (IRC-only) |
| /list | List server channels | n/a (IRC-only) |
| /load | Load alias/popup/script file | n/a (no host capability) |
| /loadbuf | Load file lines into a window | n/a (no host capability) |
| /localinfo | Set/query local network info | n/a (no host capability) |
| /log | Toggle logging for window | n/a (no host capability) |
| /logview | View text file in log viewer | n/a (no host capability) |
| /markasread | Mark window as read | fits-but-deferred |
| /mdi | Cascade/tile MDI child windows | n/a (client-only chrome) |
| /me | Send action to active window | v1 |
| /menubar | Toggle menu bar visibility | n/a (client-only chrome) |
| /mkdir | Create a directory | n/a (no host capability) |
| /mnick | Set main nickname | n/a (IRC-only) |
| /mode | Change channel or user mode | n/a (IRC-only) |
| /msg | Send a private message | v1 |
| /names | Request channel names list | n/a (IRC-only) |
| /nick | Change current nickname | n/a (IRC-only) |
| /noop | Evaluate parameters with no operation | v1 (Wren native) |
| /notice | Send notice to user or channel | fits-but-deferred |
| /notify | Add/remove user from notify list | fits-but-deferred |
| /omsg | Send message to channel ops only | n/a (IRC-only) |
| /onotice | Send notice to channel ops only | n/a (IRC-only) |
| /op | Give op status | n/a (IRC-only) |
| /part (also /leave) | Leave a channel | v1 |
| /partall | Leave all joined channels | fits-but-deferred |
| /pdcc | Pre-send DCC packets | n/a (no host capability) |
| /perform | Toggle perform commands on connect | fits-but-deferred |
| /play | Play text file to channel/nick line-by-line | fits-but-deferred |
| /pop | Delayed op of a nick | n/a (IRC-only) |
| /protect | Add/remove user from protect list | n/a (IRC-only) |
| /pvoice | Delayed voice of a nick | n/a (IRC-only) |
| /qme | Send action to all open queries | fits-but-deferred |
| /qmsg | Send message to all open queries | fits-but-deferred |
| /query | Open private chat window | v1 |
| /queryrn | Rename target of a query window | fits-but-deferred |
| /quit | Quit IRC with message | n/a (IRC-only) |
| /raw (also /quote) | Send raw command to server | n/a (IRC-only) |
| /reload | Reload alias/popup/script file | v2 |
| /remini | Remove section or item from INI | n/a (no host capability) |
| /remote | Toggle remote events listening | fits-but-deferred |
| /remove | Delete a file from disk | n/a (no host capability) |
| /rename | Rename a file on disk | n/a (no host capability) |
| /renwin | Rename a custom window | n/a (no host capability) |
| /resetidle | Reset idle timer | fits-but-deferred |
| /return | Return a value from alias | v1 (Wren native) |
| /returnex | Return value, continue processing | fits-but-deferred |
| /rlevel | Remove user level matches | n/a (IRC-only) |
| /rline | Replace line in custom listbox | n/a (no host capability) |
| /rmdir | Remove a directory | n/a (no host capability) |
| /run | Run an external program | n/a (no host capability) |
| /ruser | Remove user from users list | n/a (IRC-only) |
| /save | Save popups or user/variables to file | n/a (no host capability) |
| /savebuf | Save window buffer to file | n/a (no host capability) |
| /saveini | Sync INI files to disk | n/a (no host capability) |
| /say | Send text to active window | v1 |
| /scid | Run command on specific connection ID | n/a (IRC-only) |
| /scon | Run command on specific server connection | n/a (IRC-only) |
| /server | Connect to a server | n/a (IRC-only) |
| /set | Set a global variable | v2 |
| /setlayer | Set window opacity 0-255 | n/a (client-only chrome) |
| /showmirc | Show/hide/restore main window | n/a (client-only chrome) |
| /signal | Trigger a signal event in scripts | n/a (no host capability) |
| /sline | Select line in custom listbox/nicklist | n/a (no host capability) |
| /sockaccept /sockclose /socklist /socklisten /sockmark /sockopen /sockpause /sockread /sockrename /sockudp /sockwrite | Raw TCP/UDP sockets | n/a (no host capability) |
| /sound | Send sound request to user | n/a (legacy) |
| /speak | Speak text via TTS | n/a (legacy) |
| /splay | Play sound file locally | n/a (legacy) |
| /sreq | Set DCC send request behavior | n/a (no host capability) |
| /strip | Toggle stripping of control codes | fits-but-deferred |
| /switchbar | Toggle window switchbar visibility | n/a (client-only chrome) |
| /timer | Schedule recurring or delayed command | v2 |
| /timestamp | Toggle event timestamping | fits-but-deferred |
| /titlebar | Set main titlebar text | n/a (client-only chrome) |
| /tnick | Set temporary nickname | n/a (IRC-only) |
| /tokenize | Split text into $1 $2 ... using delimiter | v1 (Wren native) |
| /toolbar | Configure toolbar buttons | n/a (client-only chrome) |
| /topic | Set channel topic | v2 |
| /treebar | Toggle treebar visibility | n/a (client-only chrome) |
| /unload | Unload alias/script file | fits-but-deferred |
| /unset | Unset a variable | v2 |
| /updatenl | Refresh nickname list and IAL | n/a (IRC-only) |
| /url | Manage URL list | fits-but-deferred |
| /var | Declare a local variable | v1 (Wren native) |
| /vcadd /vcmd /vcrem | Voice command management | n/a (legacy) |
| /voice | Voice/devoice a user | n/a (IRC-only) |
| /wavplay | Play a .wav file locally | n/a (legacy) |
| /while | While loop | v1 (Wren native) |
| /who | Send WHO request to server | n/a (IRC-only) |
| /whois | Send WHOIS request to server | n/a (IRC-only) |
| /whowas | Send WHOWAS request to server | n/a (IRC-only) |
| /window | Create or manipulate a custom @window | n/a (no host capability) |
| /winhelp | Open external Windows help file | n/a (legacy) |
| /write | Write a line to a text file | n/a (no host capability) |
| /writeini | Write a value to an INI file | n/a (no host capability) |

### Identifiers

| Identifier | Description | Status |
|---|---|---|
| $! | Last evaluated identifier value | fits-but-deferred |
| $& | Line continuation marker | v1 (Wren native) |
| $+ | Concatenation operator between params | v1 (Wren native) |
| $1, $2, $3 ... $N | Positional alias/event parameters | v1 |
| $1- | All parameters from N to end | v1 |
| $? | Prompt user for text input | fits-but-deferred |
| $?! | Yes/no confirmation prompt | fits-but-deferred |
| $?* | Password input prompt | fits-but-deferred |
| $abook | Address book entry info | n/a (client-only chrome) |
| $abs | Absolute value of a number | v1 (Wren native) |
| $acos | Arc cosine | v1 (Wren native) |
| $active | Name of currently active window | fits-but-deferred |
| $activewid | Window ID of active window | n/a (no host capability) |
| $adate | Date in US format | v1 |
| $address | User address from IAL | n/a (IRC-only) |
| $alias | Filename of Nth loaded alias file | fits-but-deferred |
| $and | Bitwise AND | v1 (Wren native) |
| $anick | Your alternate nickname | n/a (IRC-only) |
| $ansi2mirc | Convert ANSI codes to mIRC color codes | fits-but-deferred |
| $appactive | mIRC is foreground application | n/a (client-only chrome) |
| $appstate | mIRC display state | n/a (client-only chrome) |
| $argon2 | Argon2 key derivation | fits-but-deferred |
| $asc | ASCII code of a character | v1 (Wren native) |
| $asctime | Format ctime value as date string | v1 |
| $asin | Arc sine | v1 (Wren native) |
| $atan | Arc tangent | v1 (Wren native) |
| $atan2 | Two-argument arc tangent | v1 (Wren native) |
| $away | Whether you are away | n/a (IRC-only) |
| $awaymsg | Current away message | n/a (IRC-only) |
| $awaytime | Time since marked away | n/a (IRC-only) |
| $base | Convert number between bases | v1 (Wren native) |
| $bfind | Find pattern in binary variable | n/a (no host capability) |
| $biton | Set Nth bit on | v1 (Wren native) |
| $bitoff | Set Nth bit off | v1 (Wren native) |
| $bnot | Bitwise NOT on a value | v1 (Wren native) |
| $bvar | Read bytes from binary variable | n/a (no host capability) |
| $bytes | Comma-format a number as bytes | v1 (Wren native) |
| $calc | Evaluate math expression | v1 (Wren native) |
| $caller | What feature called this script | fits-but-deferred |
| $cb | Clipboard text | fits-but-deferred |
| $cbrt | Cube root | v1 (Wren native) |
| $ceil | Round up to integer | v1 (Wren native) |
| $chan | Current channel name | v1 |
| $chan(N) | Info about Nth joined channel | v1 |
| $chanmodes | Channel modes supported by server | n/a (IRC-only) |
| $chantypes | Channel prefix characters supported | n/a (IRC-only) |
| $chat | DCC chat window info | n/a (no host capability) |
| $chr | Character from ASCII code | v1 (Wren native) |
| $click | Picture-window click history | n/a (no host capability) |
| $cmdbox | Whether command came from editbox | fits-but-deferred |
| $cmdline | mIRC startup command line | n/a (no host capability) |
| $codepage | Available codepages | n/a (legacy) |
| $color | Color index or RGB value | fits-but-deferred |
| $com | Call a method on a COM object | n/a (no host capability) |
| $comcall | Async COM call with callback | n/a (no host capability) |
| $comchan | Channels in common with a nick | fits-but-deferred |
| $comchar | Command prefix character | fits-but-deferred |
| $comerr | Last COM error status | n/a (no host capability) |
| $compact | Main window is in compact mode | n/a (client-only chrome) |
| $compress | Compress text/binvar/file | fits-but-deferred |
| $comval | Get value from enumerated COM collection | n/a (no host capability) |
| $cos | Cosine | v1 (Wren native) |
| $cosh | Hyperbolic cosine | v1 (Wren native) |
| $count | Count substring occurrences | v1 (Wren native) |
| $cr | Carriage return character | v1 (Wren native) |
| $crc | CRC32 checksum | fits-but-deferred |
| $crc64 | CRC64 checksum | fits-but-deferred |
| $creq | DCC chat request setting | n/a (no host capability) |
| $crlf | CR+LF combination | v1 (Wren native) |
| $ctime | Seconds since epoch | v1 |
| $ctimer | Name of timer that triggered script | v2 |
| $ctrlenter | Whether Ctrl+Enter was pressed | fits-but-deferred |
| $darkmode | Dark mode active | fits-but-deferred |
| $date | Date in d/m/y format | v1 |
| $day | Name of current day | v1 |
| $daylight | Daylight savings offset | v1 |
| $dccignore | DCC ignore settings | n/a (no host capability) |
| $dccport | DCC server port | n/a (no host capability) |
| $dde | DDE XTYP_REQUEST result | n/a (no host capability) |
| $ddename | Current DDE service name | n/a (no host capability) |
| $decode | Decode encoded text | fits-but-deferred |
| $decompress | Decompress data | fits-but-deferred |
| $deltok | Delete Nth token | v1 (Wren native) |
| $dialog | Create modal dialog | n/a (no host capability) |
| $did | Get dialog control value | n/a (no host capability) |
| $didreg | Find dialog list item by regex | n/a (no host capability) |
| $didtok | Tokenized list items from dialog control | n/a (no host capability) |
| $didwm | Find dialog list item by wildcard | n/a (no host capability) |
| $disk | Disk drive info | n/a (no host capability) |
| $dlevel | Default user level | n/a (IRC-only) |
| $dll | Call function in a DLL | n/a (no host capability) |
| $dname | Current dialog name | n/a (no host capability) |
| $dqwindow | Single message window state | n/a (client-only chrome) |
| $duration | Format seconds as duration | v1 |
| $ebeeps | Whether sound alerts enabled | n/a (client-only chrome) |
| $editbox | Text from a window's editbox | fits-but-deferred |
| $emailaddr | Email from Connect dialog | n/a (IRC-only) |
| $encode | Encode text | fits-but-deferred |
| $envvar | Environment variable | n/a (no host capability) |
| $eval | Evaluate text recursively | v1 (Wren native) |
| $event | Name of current event | v1 |
| $eventparms | Event-specific parameters | v1 |
| $exists | Whether file/dir exists | n/a (no host capability) |
| $exiting | mIRC exit status | n/a (client-only chrome) |
| $false | Boolean false | v1 (Wren native) |
| $feof | At end of file | n/a (no host capability) |
| $ferr | File access error occurred | n/a (no host capability) |
| $fgetc | Next char from open file | n/a (no host capability) |
| $file | File properties | n/a (no host capability) |
| $filename | Name of incoming DCC file | n/a (no host capability) |
| $filtered | Lines filtered by /filter | n/a (no host capability) |
| $finddir | Recursive directory search | n/a (no host capability) |
| $findfile | Recursive file search | n/a (no host capability) |
| $findtok | Position of Nth matching token | v1 (Wren native) |
| $findtokcs | Case-sensitive $findtok | v1 (Wren native) |
| $fline | Find line in window by pattern | n/a (no host capability) |
| $floor | Round down to integer | v1 (Wren native) |
| $font | Available system fonts | n/a (client-only chrome) |
| $fopen | Open file handle info | n/a (no host capability) |
| $fread | Read line/bytes from open file | n/a (no host capability) |
| $fromeditbox | Called directly from editbox | fits-but-deferred |
| $fserve | DCC fileserver window info | n/a (no host capability) |
| $fulldate | Full date string | v1 |
| $fullname | Full name from Connect dialog | n/a (IRC-only) |
| $fullscreen | Fullscreen app running | n/a (client-only chrome) |
| $get | DCC get progress info | n/a (no host capability) |
| $getdir | DCC get directory | n/a (no host capability) |
| $getdot | RGB color of pixel | n/a (no host capability) |
| $gettok | Nth token in text | v1 (Wren native) |
| $gmt | Current GMT in ctime format | v1 |
| $gcd | Greatest common divisor | v1 (Wren native) |
| $group | Group of current event | fits-but-deferred |
| $halted | Whether script has halted | fits-but-deferred |
| $hash | Hash a string to N bits | fits-but-deferred |
| $height | Pixel height of text | n/a (no host capability) |
| $hfind | Find matching hash table item | n/a (no host capability) |
| $hget | Get hash table item | n/a (no host capability) |
| $highlight | Highlight enabled / settings | n/a (client-only chrome) |
| $hmac | HMAC authentication code | fits-but-deferred |
| $host | Local hostname | n/a (no host capability) |
| $hotline | Full line containing hotlink trigger | n/a (no host capability) |
| $hotlinepos | Line/word position of hotlink trigger | n/a (no host capability) |
| $hotp | HMAC-based one-time password | fits-but-deferred |
| $hypot | Length of hypotenuse | v1 (Wren native) |
| $ial | IAL active flag | n/a (IRC-only) |
| $ial() | Nth address matching mask in IAL | n/a (IRC-only) |
| $ialchan | Nth address in channel matching mask | n/a (IRC-only) |
| $ibl | Internal ban list entry | n/a (IRC-only) |
| $iel | Internal exception list entry | n/a (IRC-only) |
| $iif | Inline if-then-else | v1 (Wren native) |
| $iil | Internal invite list entry | n/a (IRC-only) |
| $ignore | Ignore list entry | fits-but-deferred |
| $inellipse | Point inside ellipse test | n/a (no host capability) |
| $ini | INI file topic/item access | n/a (no host capability) |
| $inpaste | Whether text was pasted in editbox | fits-but-deferred |
| $inpoly | Point inside polygon test | n/a (no host capability) |
| $inrect | Point inside rectangle test | n/a (no host capability) |
| $inroundrect | Point inside rounded rect test | n/a (no host capability) |
| $input | Custom input dialog | fits-but-deferred |
| $instok | Insert token at Nth position | v1 (Wren native) |
| $int | Integer part with no rounding | v1 (Wren native) |
| $intersect | Where two lines intersect | v1 (Wren native) |
| $iql | Internal quiet list entry | n/a (IRC-only) |
| $ip | Your IP address | n/a (no host capability) |
| $isadmin | Whether running as administrator | n/a (no host capability) |
| $isalias | Whether alias is defined | fits-but-deferred |
| $isalnum | Text is alphanumeric | v1 (Wren native) |
| $isalpha | Text is alphabetic | v1 (Wren native) |
| $isbit | Whether Nth bit is set | v1 (Wren native) |
| $isdde | Whether DDE service is active | n/a (no host capability) |
| $isdir | Whether directory exists | n/a (no host capability) |
| $isfile | Whether file exists | n/a (no host capability) |
| $isid | Called as identifier (not command) | fits-but-deferred |
| $islower | Text is lowercase | v1 (Wren native) |
| $isnum | Value is a number | v1 (Wren native) |
| $istok | Token exists in text | v1 (Wren native) |
| $istokcs | Case-sensitive $istok | v1 (Wren native) |
| $isupper | Text is uppercase | v1 (Wren native) |
| $knick | Kicked user's nickname | n/a (IRC-only) |
| $lactive | Last active window name | fits-but-deferred |
| $lactivewid | Last active window ID | fits-but-deferred |
| $lcm | Least common multiple | v1 (Wren native) |
| $left | Leftmost N characters of text | v1 (Wren native) |
| $len | Length of text | v1 (Wren native) |
| $level | User level for an address | n/a (IRC-only) |
| $lf | Linefeed character | v1 (Wren native) |
| $line | Nth line in a custom window | n/a (no host capability) |
| $lines | Line count of a text file | n/a (no host capability) |
| $link | Nth server in Links window | n/a (IRC-only) |
| $localip | Local IP address | n/a (no host capability) |
| $lock | Lock settings status | n/a (client-only chrome) |
| $locked | Whether mIRC is locked | n/a (client-only chrome) |
| $log | Log file path for window | n/a (no host capability) |
| $log2 | Log base 2 | v1 (Wren native) |
| $log10 | Log base 10 | v1 (Wren native) |
| $logdir | Configured logs directory | n/a (no host capability) |
| $logstamp | Time in logging stamp format | fits-but-deferred |
| $logstampfmt | Logging timestamp format | fits-but-deferred |
| $longfn | Convert short to long filename | n/a (legacy) |
| $longip | IP address to long integer or back | v1 (Wren native) |
| $lower | Lowercase text | v1 (Wren native) |
| $ltimer | Last started timer ID | v2 |
| $mask | Mask address with type | n/a (IRC-only) |
| $matchtok | Tokens containing substring | v1 (Wren native) |
| $matchtokcs | Case-sensitive $matchtok | v1 (Wren native) |
| $max | Maximum of values | v1 (Wren native) |
| $maxlens / $maxlenm / $maxlenl | Max string lengths | fits-but-deferred |
| $md5 | MD5 hash | fits-but-deferred |
| $me | Your current nickname | v1 |
| $mid | N chars at position S | v1 (Wren native) |
| $midi | Currently playing MIDI info | n/a (legacy) |
| $mididir | MIDI directory path | n/a (legacy) |
| $min | Minimum of values | v1 (Wren native) |
| $mircdir | mIRC settings directory | n/a (no host capability) |
| $mircexe | Full path to mirc.exe | n/a (no host capability) |
| $mircini | Primary INI filename | n/a (no host capability) |
| $mircpid | mIRC process ID | n/a (no host capability) |
| $mklogfn | Format filename for logging | n/a (no host capability) |
| $mnick | Your main nickname | n/a (IRC-only) |
| $modespl | Max mode params per command | n/a (IRC-only) |
| $modinv | Modular multiplicative inverse | v1 (Wren native) |
| $mouse | Mouse position and button state | n/a (no host capability) |
| $mp3 | Currently playing MP3 info | n/a (legacy) |
| $msfile | Multi-file selection dialog | n/a (no host capability) |
| $msgstamp | UTC timestamp from server message | n/a (IRC-only) |
| $msgtags | IRCv3 message tags | n/a (IRC-only) |
| $network | Current IRC network name | n/a (IRC-only) |
| $newnick | New nickname after /nick change | fits-but-deferred |
| $nick | Nickname of event source | v1 |
| $nick(#,N) | Nth nickname in channel listbox | fits-but-deferred |
| $nickmode | Channel nickname modes supported | n/a (IRC-only) |
| $nofile | Path with filename stripped | n/a (no host capability) |
| $nopath | Filename with path stripped | n/a (no host capability) |
| $noqt | Remove enclosing quotes | v1 (Wren native) |
| $not | Binary NOT | v1 (Wren native) |
| $notify | Notify list active flag | fits-but-deferred |
| $notify(N) | Nth nickname in Notify list | fits-but-deferred |
| $null | Empty/undefined value | v1 (Wren native) |
| $numeric | Current numeric event number | n/a (IRC-only) |
| $numtok | Number of tokens in text | v1 (Wren native) |
| $online | Online timer seconds | n/a (IRC-only) |
| $onlineserver | Online seconds for current server | n/a (IRC-only) |
| $onlinetotal | Total online seconds | n/a (IRC-only) |
| $onpoly | Polygon overlap test | n/a (no host capability) |
| $opnick | Op-prefixed nickname | n/a (IRC-only) |
| $or | Bitwise OR | v1 (Wren native) |
| $ord | Append ordinal suffix to number | v1 (Wren native) |
| $os | Operating system version | n/a (no host capability) |
| $parmN | Nth event parameter | v1 |
| $parms | Untokenized parameters | v1 |
| $passivedcc | Passive DCC enabled | n/a (no host capability) |
| $pbkdf2 | PBKDF2 key derivation | fits-but-deferred |
| $pi | Mathematical constant pi | v1 (Wren native) |
| $pic | Picture file properties | n/a (no host capability) |
| $port | Connected server port | n/a (IRC-only) |
| $portable | mIRC running in portable mode | n/a (no host capability) |
| $pos | Position of Nth substring occurrence | v1 (Wren native) |
| $powmod | Modular exponentiation | v1 (Wren native) |
| $prefix | Channel nickname prefix chars | n/a (IRC-only) |
| $puttok | Overwrite Nth token | v1 (Wren native) |
| $qt | Add/strip enclosing quotes | v1 (Wren native) |
| $query | Nth open query window nickname | v1 |
| $r | Shortcut for $rand | v1 |
| $rand | Random number/letter in range | v1 |
| $rands | Cryptographically secure random | v1 |
| $rawmsg | Raw server message text | n/a (IRC-only) |
| $read | Read line from text file | n/a (no host capability) |
| $readini | Read value from INI file | n/a (no host capability) |
| $readn | Line number matched by last $read | n/a (no host capability) |
| $regex | Regex pattern match | fits-but-deferred |
| $regerrstr | Last regex error message | fits-but-deferred |
| $regml | Nth regex match | fits-but-deferred |
| $regmlex | Regex capture group from many results | fits-but-deferred |
| $regsub | Regex search and replace | fits-but-deferred |
| $regsubex | Regex replace with evaluated subtext | fits-but-deferred |
| $remove | Remove substring occurrences | v1 (Wren native) |
| $removecs | Case-sensitive $remove | v1 (Wren native) |
| $remtok | Remove Nth matching token | v1 (Wren native) |
| $remtokcs | Case-sensitive $remtok | v1 (Wren native) |
| $replace | Replace substring occurrences | v1 (Wren native) |
| $replacecs | Case-sensitive $replace | v1 (Wren native) |
| $replacex | Replace except prior replacements | v1 (Wren native) |
| $replacexcs | Case-sensitive $replacex | v1 (Wren native) |
| $reptok | Replace Nth matching token | v1 (Wren native) |
| $reptokcs | Case-sensitive $reptok | v1 (Wren native) |
| $result | Last /return value | v1 (Wren native) |
| $rgb | Convert to RGB color value | fits-but-deferred |
| $right | Rightmost N characters | v1 (Wren native) |
| $round | Round to D decimals | v1 (Wren native) |
| $samepath | Whether two paths are equivalent | n/a (no host capability) |
| $script | Current script filename | fits-but-deferred |
| $scriptdir | Directory of current script | fits-but-deferred |
| $sdir | Folder selection dialog | n/a (no host capability) |
| $send | DCC send progress info | n/a (no host capability) |
| $server | Connected server name | n/a (IRC-only) |
| $server(N) | Nth server in server list | n/a (IRC-only) |
| $serverip | Server IP address | n/a (IRC-only) |
| $servertarget | Last /server target | n/a (IRC-only) |
| $sfile | File selection dialog | n/a (no host capability) |
| $sfstate | File-dialog state | n/a (no host capability) |
| $sha1 / $sha256 / $sha384 / $sha512 | SHA family hashes | fits-but-deferred |
| $shortfn | Convert long to short filename | n/a (legacy) |
| $show | Whether command should display output | fits-but-deferred |
| $signal | Name of triggering signal | n/a (no host capability) |
| $sin / $sinh | Sine / hyperbolic sine | v1 (Wren native) |
| $sline | Selected line in custom window | n/a (no host capability) |
| $snick / $snicks / $snotify | Selected nick(s) in listbox | fits-but-deferred |
| $sock / $sockbr / $sockerr / $sockname | Socket state | n/a (no host capability) |
| $sorttok / $sorttokcs | Sort tokens | v1 (Wren native) |
| $sqrt | Square root | v1 (Wren native) |
| $sreq | DCC send request setting | n/a (no host capability) |
| $ssl / $sslcertvalid / $ssldll / $sslhash / $ssllibdll / $sslready / $sslversion | SSL state | n/a (no host capability) |
| $starting | Whether mIRC is starting up | fits-but-deferred |
| $status | Server connection status | n/a (IRC-only) |
| $str | Repeat text N times | v1 (Wren native) |
| $strip | Strip color/format control codes | fits-but-deferred |
| $stripped | Count of stripped control codes | fits-but-deferred |
| $style | Style flags for menu items | n/a (client-only chrome) |
| $submenu | Dynamic submenu generator | n/a (client-only chrome) |
| $sysdir | System folder paths | n/a (no host capability) |
| $tan / $tanh | Tangent / hyperbolic tangent | v1 (Wren native) |
| $target | Target of current event | v1 |
| $tempfn | Unique temporary filename | n/a (no host capability) |
| $ticks | Ticks since OS startup | v1 |
| $ticksqpc | High-resolution ticks since startup | v1 |
| $time | Current time hh:mm:ss | v1 |
| $timer | Timer info by ID/name | v2 |
| $timestamp | Time in event timestamp format | v1 |
| $timestampfmt | Event timestamp format | fits-but-deferred |
| $timezone | Timezone offset in seconds | v1 |
| $titlebar | Current titlebar text | n/a (client-only chrome) |
| $token | Token info | v1 (Wren native) |
| $toolbar | Toolbar button info | n/a (client-only chrome) |
| $topic | Channel topic | v2 |
| $totp | Time-based one-time password | fits-but-deferred |
| $trust | DCC trust list entry | n/a (no host capability) |
| $true | Boolean true | v1 (Wren native) |
| $ulist | User in users list | n/a (IRC-only) |
| $ulevel | Level of triggering user | n/a (IRC-only) |
| $unsafe | Defer evaluation one level | fits-but-deferred |
| $upper | Uppercase text | v1 (Wren native) |
| $uptime | mIRC/server/system uptime ms | fits-but-deferred |
| $url | Active browser URL or URL list entry | n/a (no host capability) |
| $urlget | HTTP GET request | n/a (no host capability) |
| $usermode | Current server usermode | n/a (IRC-only) |
| $utfdecode / $utfencode | UTF-8 encode/decode | fits-but-deferred |
| $v1 / $v2 | Operands from last if comparison | v1 (Wren native) |
| $var | Variable info by name/index | v2 |
| $vcmd / $vcmdstat / $vcmdver | Voice command state | n/a (legacy) |
| $version | mIRC version number | fits-but-deferred |
| $wid | Current window ID | fits-but-deferred |
| $wildtok / $wildtokcs | Nth token matching wildcard | v1 (Wren native) |
| $width | Pixel width of text | n/a (no host capability) |
| $window | Window properties | fits-but-deferred |
| $wrap | Word-wrap text to pixel width | fits-but-deferred |
| $xor | Bitwise XOR | v1 (Wren native) |
| $zip | ZIP archive operations | n/a (no host capability) |

### Events

| Event | Fires when | Status |
|---|---|---|
| on ACTION | Channel/query action (/me) message received | v1 |
| on ACTIVE | Active window changes | fits-but-deferred |
| on AGENT | Voice agent event fires | n/a (legacy) |
| on APPACTIVE | mIRC gains/loses application focus | fits-but-deferred |
| on BAN | A user is banned on a channel | n/a (IRC-only) |
| on CHAT | DCC chat message received | n/a (no host capability) |
| on CLOSE | Window closes | fits-but-deferred |
| on CONNECT | Connected to IRC server | n/a (IRC-only) |
| on CONNECTFAIL | Server connection fails | n/a (IRC-only) |
| on CTCP | CTCP request received | fits-but-deferred |
| on CTCPREPLY | CTCP reply received | fits-but-deferred |
| on DCCSERVER | DCC server receives a connection | n/a (no host capability) |
| on DEHELP | User loses halfop status | n/a (IRC-only) |
| on DEOP | User is deopped on a channel | n/a (IRC-only) |
| on DEVOICE | User is devoiced on a channel | n/a (IRC-only) |
| on DIALOG | Dialog control interaction occurs | n/a (no host capability) |
| on DISCONNECT | Disconnected from IRC server | n/a (IRC-only) |
| on DNS | /dns resolution completes | n/a (no host capability) |
| on ERROR | Server sends ERROR message | n/a (IRC-only) |
| on EXIT | mIRC is shutting down | fits-but-deferred |
| on FILERCVD | DCC file fully received | n/a (no host capability) |
| on FILESENT | DCC file fully sent | n/a (no host capability) |
| on FONT | Window font is changed | n/a (client-only chrome) |
| on GETFAIL | DCC get fails | n/a (no host capability) |
| on HELP | User is given halfop | n/a (IRC-only) |
| on HOTLINK | Mouse hover/dblclick on matching word | n/a (no host capability) |
| on INPUT | Editbox text submitted by user | v1 |
| on INVITE | You are invited to a channel | n/a (IRC-only) |
| on JOIN | A user joins a channel you are on | v1 |
| on KEYDOWN | Key pressed in a custom window | n/a (no host capability) |
| on KEYUP | Key released in a custom window | n/a (no host capability) |
| on KICK | A user is kicked from a channel | n/a (IRC-only) |
| on LOAD | Script file is loaded | fits-but-deferred |
| on LOGON | Server login complete (pre-MOTD) | n/a (IRC-only) |
| on MIDIEND | MIDI playback finishes | n/a (legacy) |
| on MODE | Channel mode changed by user | n/a (IRC-only) |
| on MP3END | MP3 playback finishes | n/a (legacy) |
| on NICK | User on a shared channel changes nick | fits-but-deferred |
| on NOSOUND | Sound request received but file missing | n/a (legacy) |
| on NOTICE | Notice received from user or server | fits-but-deferred |
| on NOTIFY | Notify-list user comes online | fits-but-deferred |
| on OP | User is given op on a channel | n/a (IRC-only) |
| on OPEN | Query or chat window opens | fits-but-deferred |
| on PARSELINE | Inbound or outbound server line | n/a (IRC-only) |
| on PART | A user parts a channel you are on | v1 |
| on PING | Server PING received | n/a (IRC-only) |
| on PONG | Server PONG received | n/a (IRC-only) |
| on PLAYEND | /play playback finishes | fits-but-deferred |
| on QUIT | A user on a shared channel quits IRC | n/a (IRC-only) |
| on RAWMODE | Raw mode string received | n/a (IRC-only) |
| on SENDFAIL | DCC send fails | n/a (no host capability) |
| on SERV | Connection to a serv is established | n/a (IRC-only) |
| on SERVERMODE | Server changes a channel mode | n/a (IRC-only) |
| on SERVEROP | Server ops your nick | n/a (IRC-only) |
| on SIGNAL | /signal triggers a signal event | n/a (no host capability) |
| on SNOTICE | Server notice received | n/a (IRC-only) |
| on SOCKCLOSE / SOCKLISTEN / SOCKOPEN / SOCKREAD / SOCKWRITE | Socket events | n/a (no host capability) |
| on START | mIRC has finished starting up | fits-but-deferred |
| on SUSPEND | System enters suspend/sleep | fits-but-deferred |
| on RESUME | System resumes from suspend/sleep | fits-but-deferred |
| on TABCOMP | Tab key pressed in editbox | fits-but-deferred |
| on TEXT | Channel or private text message received | v1 |
| on TOPIC | A channel topic is changed | v2 |
| on UDPREAD | UDP datagram received | n/a (no host capability) |
| on UNBAN | A ban is removed on a channel | n/a (IRC-only) |
| on UNLOAD | Script file is unloaded | fits-but-deferred |
| on UNOTIFY | Notify-list user goes offline | fits-but-deferred |
| on USERMODE | Your user mode is changed | n/a (IRC-only) |
| on VCMD | Voice command recognized | n/a (legacy) |
| on VOICE | User is given voice on a channel | n/a (IRC-only) |
| on WALLOPS | WALLOPS message received | n/a (IRC-only) |
| on WAVEEND | WAV playback finishes | n/a (legacy) |
| ctcp event | CTCP-specific event handler | fits-but-deferred |
| raw event | Raw server numeric or unknown command | n/a (IRC-only) |
| menu event | Popup menu definition (not a runtime event) | n/a (client-only chrome) |

### Feature subsystems

| Feature | What it does | Status |
|---|---|---|
| Address book | Stores nick/address/info for contacts | fits-but-deferred |
| Agents (MS Agent) | Animated speech-synth desktop agents | n/a (legacy) |
| Aliases | Custom `/command` definitions | v1 |
| Background images | Per-window wallpaper images | n/a (client-only chrome) |
| Big floats | Arbitrary-precision math via `.bf` | n/a (no host capability) |
| Binary variables | `&name` byte buffers for binary data | n/a (no host capability) |
| Channel central | Per-channel modes/topic/limits UI | n/a (IRC-only) |
| Channels list dialog | `/list` browser UI | n/a (IRC-only) |
| Clipboard access | Read/write system clipboard | fits-but-deferred |
| Color / control codes | mIRC color and format escapes in text | fits-but-deferred |
| COM objects | Call Windows COM/ActiveX from script | n/a (no host capability) |
| CTCP events | React to client-to-client protocol pings | fits-but-deferred |
| Custom dialogs | `/dialog` GUI builder | n/a (no host capability) |
| Custom @windows | Script-owned listbox/picture windows | n/a (no host capability) |
| DCC chat | Direct client-to-client text chat | n/a (no host capability) |
| DCC file transfer | DCC send/get file transfer | n/a (no host capability) |
| DCC server | Listen for incoming DCC requests | n/a (no host capability) |
| DDE | Dynamic data exchange with apps | n/a (no host capability) |
| Debug logging | Log raw IRC traffic | fits-but-deferred |
| DLL support | Call native DLLs from script | n/a (no host capability) |
| DNS resolution | `/dns` lookup queue | n/a (no host capability) |
| Drawing/picture windows | Drawable bitmap surfaces | n/a (no host capability) |
| Editbox API | Read/write input editboxes | fits-but-deferred |
| Encoding helpers | base64/UTF-8 encode/decode | fits-but-deferred |
| Encryption hashes | SHA/MD5/HMAC/Argon2/PBKDF2/TOTP/HOTP | fits-but-deferred |
| Events / on handlers | Subscribe to runtime events | v1 |
| File handling | Read/write disk files via handles | n/a (no host capability) |
| File picker dialogs | `$sfile`/`$sdir`/`$msfile` | n/a (no host capability) |
| Filter / sort | `/filter` over file/window content | n/a (no host capability) |
| Finger | IRC finger queries | n/a (IRC-only) |
| Flash window | Flash window/taskbar for attention | v1 |
| Flood control | mIRC flood protection settings | n/a (IRC-only) |
| Groups | Enable/disable named script groups | fits-but-deferred |
| Hash tables | In-memory `/hadd` keyed storage | n/a (no host capability) |
| Highlight | Nick/word highlight notifications | fits-but-deferred |
| Hotlinks | Inline-text hover/click handlers | n/a (no host capability) |
| Identd | Built-in identd server | n/a (IRC-only) |
| If-then-else / while | Script control flow | v1 (Wren native) |
| Ignore list | Suppress messages from users | fits-but-deferred |
| Internal address list (IAL) | Cache of nick→address mappings | n/a (IRC-only) |
| INI file I/O | `/writeini` `/readini` storage | n/a (no host capability) (use Storage instead) |
| Logging | Per-window chat log files | n/a (no host capability) |
| Math identifiers | abs/sin/cos/log/etc. | v1 (Wren native) |
| Menus / popups | Right-click custom menus | n/a (client-only chrome) |
| Multi-server | `/scon` `/scid` multi-connection | n/a (IRC-only) |
| Nick colors | Color users in channel list | n/a (client-only chrome) |
| Notify list | Watch users come online | fits-but-deferred |
| Online timer | Track time spent online | fits-but-deferred |
| Options dialogs | mIRC settings UI | n/a (client-only chrome) |
| Perform | Auto-run commands on connect | fits-but-deferred |
| Popups system | `popups.ini` right-click menu config | n/a (client-only chrome) |
| Random number identifiers | `$rand` / `$rands` | v1 |
| Raw events | Catch unknown server messages | n/a (IRC-only) |
| Regular expressions | `$regex` / `$regsub` / `$regml` | fits-but-deferred |
| Remote scripts | Event-driven script files | v1 |
| Script-to-script signals | `/signal` cross-script messaging | n/a (no host capability) |
| SendMessage API | External programs control mIRC | n/a (no host capability) |
| Server list | mIRC's stored servers | n/a (IRC-only) |
| Sockets (TCP/UDP) | Raw networking from script | n/a (no host capability) |
| Sound requests / playback | Send/play .wav/.mid sound files | n/a (legacy) |
| Speech / TTS | `/speak` text-to-speech | n/a (legacy) |
| SSL | Encrypted server connections | n/a (IRC-only) |
| Switchbar / treebar / toolbar | mIRC chrome bars | n/a (client-only chrome) |
| Sysinfo identifiers | `$os` `$ip` `$mircexe` etc. | n/a (no host capability) |
| Theme / colors / font | Configure UI appearance | n/a (client-only chrome) |
| Timers | `/timer` scheduled command execution | v2 |
| Timestamping | Add time prefixes to lines | fits-but-deferred |
| Tokenize / token identifiers | Split/manipulate delimited strings | v1 (Wren native) |
| Topic | Get/set channel topic | v2 |
| Tray icon | Minimize to taskbar tray | n/a (legacy) |
| URL list | mIRC URL history | n/a (client-only chrome) |
| Users / levels | `users.ini` access-level list | n/a (IRC-only) |
| Variables (`/set`, `/var`, `%var`) | Persistent and local script variables | v2 (`/set`) / v1 (`/var`, `%var`) |
| Voice commands | Speech-recognition control | n/a (legacy) |
| Wallops | Receive server wallops broadcasts | n/a (IRC-only) |
| WebSocket / `$urlget` | HTTP GET from script | n/a (no host capability) |
| Window management API | Create/move/size script windows | n/a (no host capability) |
| ZIP archives | `$zip` create/extract archives | n/a (no host capability) |

---

### Coverage caveat

mirc.com doesn't have flat alphabetical command/identifier indexes. The mapping above is built from the topical pages on mirc.com/help/html/ plus the main `mirc_commands.html` page, supplemented from training-data knowledge for a handful of entries where the docs returned 404: events (PARSELINE, SUSPEND/RESUME, SERV, PING/PONG/WALLOPS/SNOTICE, FONT, CONNECTFAIL, TOPIC, OPEN, CLOSE, ACTIVE, TABCOMP), legacy commands (/abook, /closemsg, /inc, /dec, /rlevel, /g*, /tray), and obscure identifiers ($script, $scriptdir, $dname, $opnick, $ulist, $halted, $localip, $mp3, $midi, $rawmsg, $event, $group, $numeric, $true, $false, $null, $target, $r, $token). Worth confirming any load-bearing entry against the docs.
