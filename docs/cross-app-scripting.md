# Cross-app scripting — design

Design for an AppleScript-equivalent automation surface on top of pc's Wren
runtime. Any user script (Scribe file, droplet, future folder action)
can launch, query, drive, and observe any windowed app in the system through
one published verb-and-event vocabulary per app. The natural-language syntax
of AppleScript is NOT a goal — we want the capability set ("tell Finder to
show desktop", "on mail received, do X", "for every Filer window whose label
starts with Trash, close it") expressed in idiomatic Wren.

**Layered on top of:** PR #57 (Wren stdlib + Scribe). This document
extends that stdlib with two new namespaces (`Apps`, `Bus`), adds a
manifest-level dictionary (`verbs:`, `events:`), and synthesises per-app Wren
classes (`Mail`, `Finder`, `Calc`…) from the dictionary at VM boot.

## Contents

1. [Goals & non-goals](#1-goals--non-goals)
2. [Context — what we already have](#2-context--what-we-already-have)
3. [Conceptual model](#3-conceptual-model)
4. [Architecture](#4-architecture)
5. [Wren-side API](#5-wren-side-api)
6. [JS-side bridge](#6-js-side-bridge)
7. [Dictionary format (manifest `verbs:` / `events:`)](#7-dictionary-format-manifest-verbs--events)
8. [Standard Suite — verbs every app gets free](#8-standard-suite--verbs-every-app-gets-free)
9. [Window proxies](#9-window-proxies)
10. [Lifecycle & cleanup](#10-lifecycle--cleanup)
11. [Error handling](#11-error-handling)
12. [Scribe "Dictionary" tab](#12-script-editor-dictionary-tab)
13. [Demo scripts](#13-demo-scripts)
14. [Build order](#14-build-order)
15. [Testing strategy](#15-testing-strategy)
16. [Open questions](#16-open-questions)
17. [Deferred / future](#17-deferred--future)

---

## 1. Goals & non-goals

### Goals

- **Cross-app verb invocation.** A script can call any declared verb on any
  running-or-not app: `Mail.compose({ to: "alice" })`, `Finder.showDesktop()`,
  `Calc.evaluate("2+2")`.
- **Cross-app event subscription.** A script can observe declared events:
  `Bus.on("mail.received", fn)`, `Bus.on("vfs.itemAdded", fn)`.
- **Dictionary as contract.** Each app declares its scriptable surface
  (verbs + events) in its manifest. Scripts, the Scribe's Dictionary
  tab, and Butler's tool list all read from the same source.
- **Wren-native syntax.** No DSL. Verb calls are method calls on synthesised
  classes; event handlers are Wren closures; collections are iterated with
  Wren `for`/filter, not a `whose`-clause parser.
- **Isolation-ready contract.** JSON-only at the script↔host boundary,
  async-only, no shared JS references through Wren. So that if apps later
  move to iframes/workers, the bridge swap is self-contained.
- **No invasive changes to app code.** Apps publish intent methods today via
  ad-hoc convention (`mail.openCompose`, `buzz.openIm`). The dictionary
  formalises the same pattern; existing methods become declared verbs by
  adding a manifest entry, not by rewriting code.

### Non-goals

- **Natural-language syntax.** `tell application "Mail" to compose to "x"`
  reads as Wren, not English.
- **Object-specifier DSL.** No `every window whose name is "X"` parser.
  Scripts filter with Wren `for`/`.where`.
- **Permission UI.** v1 ships ungated (single user, local-only). Permission
  model is a v2 concern flagged in §17.
- **Hot-swap or out-of-realm execution.** v1 assumes the existing
  same-realm-shared-heap architecture. §17 covers what's preserved for the
  eventual move.
- **Replacing the existing intent methods or URL-scheme dispatcher.** Both
  stay; the new layer sits alongside.

## 2. Context — what we already have

pc's existing primitives map cleanly onto the AppleScript stack — only the
dictionary layer is missing.

| AppleScript piece | pc analogue (today) | Gap |
|---|---|---|
| `osascript` runtime | Wren VM (`sdk/wren/index.ts`) | — |
| Scribe.app | `apps/scribe/` (PR #57) | — |
| Standard Additions (display dialog, choose file, clipboard, current date) | `Dialog`, `Clipboard`, `Time`, `Files` (PR #57 stdlib) | — |
| Application object | `loadAppModule(id)` returns the instance | No `tell` syntax exposed to scripts |
| `tell application "X" to launch / activate / quit` | `openApp(id)` / `quitApp(id)` / `killApp(id)` | Not exposed to scripts |
| Application URL/AE addressing | `sdk/system/urls.ts` (`mail:compose?…`) | Crude; one path string, no typed args |
| Application dictionary (sdef) | Ad-hoc intent methods + comment-only contract | **No declared dictionary** |
| Subscriptions (folder actions, mail rules) | `sdk/system/bus.ts` + ~20 existing `TOPIC_*` constants | Not exposed to scripts; no app-declared event list |
| AE events to a non-running app | `dispatchUrl` loads the module before calling `openUrl` | Same shape works for verbs |

### What PR #57 ships that we lean on

- `createVM({ stdlib: true })` opt-in; stdlib pre-interprets into `main`.
- `Host.callJSON(name, arg)` — the single typed-args foreign every stdlib
  class uses. JS-side methods registered under dotted names (`vfs.read`,
  `dialog.alert`, …).
- Fiber-suspending host methods (ASYNCIFY), so blocking calls
  (`Dialog.confirm`, `Time.sleep`) read sequentially in Wren.
- Per-VM `methods` table, mergeable with caller-supplied overrides.
- Scribe with persistent VM, multi-line REPL, file-backed via the
  document-window flow.

This document adds **two namespaces** (`Apps`, `Bus`), **one new manifest
field group** (`verbs:` + `events:`), and **one host-side dispatcher**
(verb dispatch + event bridge). Everything else is reuse.

## 3. Conceptual model

AppleScript's design separates three concerns. We adopt the same split.

```
┌─────────────────────────────────────────────────────────────┐
│  Wren script                                                │
│    Mail.compose({"to": "alice", "subject": "hi"})           │
│    Bus.on("vfs.itemAdded", Fn.new {|e| ... })              │
│    for (w in Finder.windows()) { w.close() }                │
└──────────────────────┬──────────────────────────────────────┘
                       │
        ┌──────────────┴───────────────┐
        │                              │
   verb dispatch                 event subscription
   (function call shape)         (pub/sub shape)
        │                              │
   ┌────▼─────┐                  ┌────▼────────┐
   │ Apps.tell │                  │ Bus.on/emit │
   │ (host)   │                  │ (host)      │
   └────┬─────┘                  └────┬────────┘
        │                              │
   loadAppModule(id)                 busOn(topic, fn)
        │                              │
   mod[verb](args)                  forwards into VM via
        │                          vm.interpret("__BusDispatch.fire(...)")
   returns result
```

**Verbs use the function-call shape** — request, await, response, error.
Targeted (one app per call), one-shot, returns a value. AppleScript's
`tell … to …` boils down to a synchronous RPC; ours is async but the
shape is identical.

**Events use the pub/sub shape** — fire-and-forget, one-to-many, no return.
Maps onto the existing `sdk/system/bus.ts` perfectly. AppleScript's folder actions,
mail rules, calendar alarms are all subscriptions; we already have the
bus, we just need to expose it to Wren and curate which topics are public.

**The dictionary** (per-app `verbs:` + `events:`) is the schema both halves
share. It's what Scribe renders in its "Dictionary" tab, what Butler
auto-generates LLM tools from, and what a future isolation refactor would
use as the JSON-RPC wire contract.

## 4. Architecture

### Verb call path (today, same-realm)

```
Wren                                     │ JS                                    │ App
─────────────────────────────────────────┼───────────────────────────────────────┼─────────────────────
Mail.compose({"to": "x"})                │                                       │
  → Host.callJSON("app.tell",            │                                       │
      {"app": "mail", "verb": "compose", │                                       │
       "args": {"to": "x"}})             │                                       │
  → foreign Host.call                    │                                       │
  → __Host.call (C)                      │                                       │
  → EM_ASYNC_JS                          │                                       │
   ─── (ASYNCIFY suspends fiber) ────→   │                                       │
                                         │ __wrenHosts.call(vmId, "app.tell", j) │
                                         │   → JSON.parse                        │
                                         │   → mod = await loadAppModule("mail") │ (registry cache hit)
                                         │                                       │   ← mail instance
                                         │   → verb = "compose"                  │
                                         │   → validate args vs dictionary       │
                                         │   → result = await mod.compose(args)  │ ← runs in-realm,
                                         │                                       │   same heap
                                         │   → JSON.stringify(result)            │
                                         │   ← string                            │
   ←── (resume fiber with string) ───   │                                       │
  ← JSON.parse → Wren value              │                                       │
```

**No serialization between JS and the app** — they share the heap; verb
args/results are plain JS values. Wren↔JS is the only mandatory boundary
and it's JSON-string-only (existing PR #57 contract).

### Event subscription path

```
Wren                                     │ JS
─────────────────────────────────────────┼─────────────────────────────────────────
Bus.on("vfs.itemAdded", fn)              │
  → id = __BusDispatch.register(fn)      │
  → Host.callJSON("bus.on",              │
      {"topic": "vfs.itemAdded",         │
       "id": id})                        │
                                         │ "bus.on": ({topic, id}) =>
                                         │   const unsub = busOn(topic, payload =>
                                         │     vm.interpret(
                                         │       `__BusDispatch.fire(${id},
                                         │          ${JSON.stringify(
                                         │             JSON.stringify(payload))})`
                                         │     )
                                         │   )
                                         │   subsByVm.get(vmId).set(id, unsub)

   ... later, app emits:                 │
                                         │ busEmit("vfs.itemAdded",
                                         │   {path: "/Home/foo.txt"})
                                         │   → subscribers run, including the
                                         │     bridge that calls vm.interpret
                                         │     to wake the Wren handler
                                         │
                                         │ vm.interpret runs through the
                                         │ existing `tail` queue, so concurrent
                                         │ events serialise — no overlap.
Wren-side __BusDispatch.fire(id, json):  │
  fn = handlers[id]                      │
  fn.call(JSON.parse(json))              │
```

### Isolation-readiness

Both paths obey one rule: **the only thing crossing the Wren↔JS bridge is
JSON.** No JS object references reach Wren. No DOM nodes, no Promises, no
class instances. If apps later move to iframes:
- The verb path becomes a `postMessage` JSON-RPC. `loadAppModule` becomes
  "ensure the iframe is mounted and post `verb-call`."
- The event path becomes a topic forwarder. `busOn` on the host side posts
  `subscribe` to the relevant iframe; iframe-side `busEmit` posts back to
  the host's bus.

The Wren-facing API is unchanged in either world. That's the point.

## 5. Wren-side API

### `Apps` — verb dispatch

```wren
// Registry queries (no app target)
import "system/scripting/apps" for Apps

Apps.list()               // → [{ "id": String, "label": String, "kind": String,
                         //      "isRunning": Bool, "category": String }, ...]
Apps.exists(id)           // → Bool — id is a registered app
Apps.isRunning(id)        // → Bool
Apps.dictionary(id)      // → { "verbs": {...}, "events": {...} }  (the manifest)

// Standard Suite verbs (registry-implemented, every app gets these)
Apps.launch(id)           // openApp(id) — windowed: show(); visual: start()
Apps.activate(id)         // launch + focus (front-most for windowed)
Apps.quit(id)             // quitApp(id) — graceful, runs close prompts
Apps.kill(id)             // killApp(id) — forceful
Apps.show(id)             // windowed only — mod.show()
Apps.hide(id)             // windowed only — mod.hide()
Apps.isVisible(id)        // windowed only — mod.isVisible()
Apps.windows(id)          // → [ AppWindow, AppWindow, ... ]  (see §9 for AppWindow)

// Verb dispatch — declared verbs from the app's dictionary
Apps.tell(id, verb)              // no-arg call
Apps.tell(id, verb, args)        // args is a Map literal {"key": value, ...}
Apps.tell(id, verb, args, opts)  // opts: {"timeout": ms, "window": idOrTitle}
                                // — see §8.5 for the window/raise contract

// Sugared per-app classes — synthesised at VM boot from each declared
// dictionary (see §7). Verbs become static methods on a class named after
// the app's label, PascalCased, and imported from "apps":
import "apps" for Calc, Filer
Filer.showDesktop()                 // ≡ Apps.tell("filer", "showDesktop")
Calc.evaluate("2+2")                // ≡ Apps.tell("calc", "evaluate", "2+2")
```

### `Bus` — event subscription

```wren
import "system/scripting/bus" for Bus

Bus.on(topic, fn)        // → id  (use to unsubscribe)
Bus.off(id)              // unsubscribe one
Bus.offAll()             // unsubscribe every sub from this VM
Bus.emit(topic, payload) // payload must be JSON-able; topic must be in the
                         // public event list (see §11 for what happens if not)

// Wildcard subscription — receive every public topic (debugging/logging)
Bus.onAny(Fn.new {|topic, payload| ... })
```

Handlers run when the next idle moment lets the VM accept an interpret;
they DO NOT run synchronously inside the JS emit (otherwise an emit from
inside Wren would re-enter the VM). See §10.

### `AppWindow` — window proxy

A `AppWindow` is a thin Wren class wrapping `{ "app": String, "id": String }`.
Property access and methods round-trip through host calls, so each access
is one async call:

```wren
import "system/scripting/apps" for Apps

var w = Apps.windows("text")[0]
w.app                    // → "text"
w.id                     // → String (instanceKey or DOM-assigned)
w.title                  // → String   (one host call)
w.label                  // → String
w.bounds                 // → [x, y, w, h]
w.minimized              // → Bool
w.focused                // → Bool

w.title = "New title"    // (one host call) — apps that don't permit retitle
                         //   throw a typed error (§11)
w.bounds = [0, 0, 800, 600]
w.focus()                // bring to front
w.minimize()
w.restore()
w.close()                // runs the document-close flow; may prompt
```

`AppWindow` is **deliberately not declared as a generic verb on every app** — it
sits at the registry level. Apps don't reimplement window addressing.

### Existing PR #57 stdlib (unchanged)

`Files`, `Dialog`, `Clipboard`, `Time`, `Host.call`, `Host.callJSON`, `JSON`,
`Ensure`, `Runtime` — all unchanged. `Runtime.capabilities` grows to
include `"app"` and `"bus"`.

## 6. JS-side bridge

### New host methods (merged into the stdlib methods table)

```js
// js/wren/stdlib-app.js  (new file, paralleling stdlib.js)
export function appMethods(vmRef) {
  return {
    "app.list": async () => JSON.stringify(appListFor()),
    "app.exists": async (json) => JSON.stringify(!!APPS[JSON.parse(json)]),
    "app.isRunning": async (json) => JSON.stringify(isRunning(JSON.parse(json))),
    "app.dictionary": async (json) => JSON.stringify(dictFor(JSON.parse(json))),

    "app.launch": async (json) => { await openApp(JSON.parse(json)); return "null"; },
    "app.activate": async (json) => { await activate(JSON.parse(json)); return "null"; },
    "app.quit": async (json) => { await quitApp(JSON.parse(json)); return "null"; },
    "app.kill": async (json) => { killApp(JSON.parse(json)); return "null"; },
    "app.show": async (json) => { /* loadAppModule + mod.show */ return "null"; },
    "app.hide": async (json) => { /* loadAppModule + mod.hide */ return "null"; },
    "app.isVisible": async (json) => { /* ... */ return JSON.stringify(...); },
    "app.windows": async (json) => JSON.stringify(windowsFor(JSON.parse(json))),

    "app.tell": async (json) => dispatchVerb(JSON.parse(json)),

    "window.get": async (json) => JSON.stringify(getWinProp(JSON.parse(json))),
    "window.set": async (json) => { setWinProp(JSON.parse(json)); return "null"; },
    "window.act": async (json) => { actOnWin(JSON.parse(json)); return "null"; },
  };
}

export function busMethods(vmRef) {
  return {
    "bus.on": async (json) => {
      const { topic, id } = JSON.parse(json);
      assertPublicTopic(topic);
      const unsub = busOn(topic, (payload) => {
        const safe = sanitizePayload(payload);
        // Queue an interpret via the VM's own tail. Failures here MUST NOT
        // throw into the emitter — log + continue.
        vmRef.vm.interpret(
          `__BusDispatch.fire(${id}, ${JSON.stringify(JSON.stringify(safe))})`
        ).catch(e => console.warn("[bus-bridge]", topic, e));
      });
      vmRef.subs.set(id, { topic, unsub });
      return "null";
    },
    "bus.off": async (json) => { /* unsub by id */ return "null"; },
    "bus.offAll": async () => { /* drain vmRef.subs */ return "null"; },
    "bus.emit": async (json) => {
      const { topic, payload } = JSON.parse(json);
      assertPublicTopic(topic);
      busEmit(topic, payload);
      return "null";
    },
  };
}
```

### `dispatchVerb` — the core of the verb path

```js
async function dispatchVerb({ app, verb, args }) {
  const entry = APPS[app];
  if (!entry) throwTyped("UNKNOWN_APP", `No app "${app}"`);

  // Standard Suite first — these don't require a declared verb
  if (STANDARD_VERBS[verb]) {
    return JSON.stringify(await STANDARD_VERBS[verb](app, args));
  }

  // Otherwise the app must declare it
  const decl = entry.verbs?.[verb];
  if (!decl) throwTyped("UNKNOWN_VERB", `${app} doesn't respond to "${verb}"`);

  // Arg validation against the declared schema
  const checked = validateArgs(decl.args, args, app, verb);

  // The app must be loaded and expose a method matching the verb name
  const mod = await loadAppModule(app);
  const fn = mod[verb];
  if (typeof fn !== "function") {
    throwTyped("VERB_NOT_IMPLEMENTED",
      `${app}'s manifest declares "${verb}" but instance doesn't export it`);
  }

  const result = await fn(checked);
  return JSON.stringify(coerceToJsonable(result));
}
```

### Auto-generated per-app classes

At VM boot (right after `loadStdlibSource()`), `createVM` interprets one
more block: a Wren source generated from every app's `verbs:` block.

```js
function synthesizeAppClasses() {
  const parts = [];
  for (const [appId, manifest] of Object.entries(APPS)) {
    if (!manifest.verbs) continue;
    const className = pascalCase(manifest.label);  // "Mail", "Finder"
    parts.push(`class ${className} {`);
    for (const [verb, _decl] of Object.entries(manifest.verbs)) {
      parts.push(`  static ${verb}() { Apps.tell("${appId}", "${verb}") }`);
      parts.push(`  static ${verb}(args) { Apps.tell("${appId}", "${verb}", args) }`);
    }
    parts.push(`}`);
  }
  return parts.join("\n");
}
```

So a script can use `Mail.compose(...)` directly without anyone hand-writing
`class Mail { ... }`. Class names collide rarely (`Calc` vs `Calc.eval`
isn't a problem); for any actual collision the manifest can override with
`scriptClass: "MyMail"`.

### Wren-side bridge stub

Always-loaded (part of the stdlib):

```wren
import "std/json" for JSON
// stdlib/app.wren
class App {
  static list() { JSON.parse(Host.call("app.list", "")) }
  static tell(id, verb) { Host.callJSON("app.tell", {"app": id, "verb": verb}) }
  static tell(id, verb, args) {
    Host.callJSON("app.tell", {"app": id, "verb": verb, "args": args})
  }
  // ... etc
}

// stdlib/bus.wren
class Bus {
  static on(topic, fn) {
    var id = __BusDispatch.register(fn)
    Host.callJSON("bus.on", {"topic": topic, "id": id})
    return id
  }
  static off(id) {
    __BusDispatch.unregister(id)
    Host.callJSON("bus.off", id)
  }
  // ...
}

class __BusDispatch {
  static handlers { __h }
  static register(fn) {
    if (__h == null) __h = {}
    __nextId = (__nextId == null) ? 1 : __nextId + 1
    __h[__nextId] = fn
    return __nextId
  }
  static unregister(id) { if (__h != null) __h.remove(id) }
  static fire(id, payloadJson) {
    if (__h == null) return
    var fn = __h[id]
    if (fn != null) {
      var payload = JSON.parse(payloadJson)
      fn.call(payload)
    }
  }
}
```

## 7. Dictionary format (manifest `verbs:` / `events:`)

Per-app manifests gain two optional fields. Apps without them stay
addressable via Standard Suite verbs (launch/quit/show/windows) and
nothing else.

```js
// apps/mail/manifest.ts
export const manifest = {
  label: "Mail",
  kind: "app",
  // ... existing fields

  scriptClass: "Mail",  // optional — defaults to PascalCase(label)

  verbs: {
    compose: {
      description: "Open a new compose window, optionally pre-filled.",
      args: {
        to:      { type: "string", optional: true },
        subject: { type: "string", optional: true },
        body:    { type: "string", optional: true },
      },
      returns: { type: "string", description: "draft id" },
    },
    send: {
      description: "Send the named draft.",
      args: { draftId: { type: "string" } },
      returns: { type: "void" },
    },
    drafts: {
      description: "Return all open draft records.",
      args: {},
      returns: { type: "list", of: "record" },
      raises: false,  // read-only query — the dispatcher's raise-after-verb
                      // (§8.5) is skipped; default (omitted) is true
    },
  },

  events: {
    received: {
      description: "Fires when a new envelope arrives.",
      payload: {
        from:    { type: "string" },
        subject: { type: "string" },
        body:    { type: "string", optional: true }, // a letter between apps has none,
        kind:    { type: "string", optional: true }, // and says what kind it is
      },
      // The actual bus topic; defaults to "<appId>.<eventName>"
      topic: "mail.received",
    },
    sent: {
      description: "Fires after an envelope is acknowledged by the relay.",
      payload: { draftId: { type: "string" }, to: { type: "string" } },
    },
  },
};
```

### Type vocabulary

Keep it small. The validator is dependency-light (no Zod for v1 to stay
under `bun test` constraints):

| `type` | Wren class | Notes |
|---|---|---|
| `"string"` | `String` | |
| `"int"` | `Num` (integer) | rejects non-integer |
| `"num"` | `Num` | |
| `"bool"` | `Bool` | |
| `"list"` | `List` | optional `of:` |
| `"record"` | `Map` | optional `shape:` |
| `"any"` | any JSON-able | |
| `"void"` | — | for `returns:` only |

`optional: true` defaults to `null` if omitted. `default: <value>` sets a
non-null default.

### Where verb handlers live

By default the dispatcher resolves a verb to a method on the app's
`create()` instance (`mod[jsMethod || verb]`) — this is right for verbs
that double as cross-app **intent methods** (`Mail.openCompose`,
`Buzz.openIm`), which other apps call directly via `loadAppModule`.

For verbs that are **only** ever invoked by scripts (e.g. Calc's
`press` / `display` / `clear`), the manifest points `scripting:` at a
separate module that exports the handlers **and** their Zod arg schemas:

```js
// apps/calc/manifest.ts
scripting: () => import("./scripting.ts"),
verbs: { press: { description }, display: { description, returns }, clear: { description } },
```

```ts
// apps/calc/scripting.ts
import { z } from "../../../vendor/zod/zod.mjs";
export const schemas = { press: z.object({ key: z.string().min(1) }), display: z.object({}), clear: z.object({}) };
export async function press(args: z.infer<typeof schemas.press>) { … }
```

The dispatcher loads that module lazily on the first `tell` (cached
thereafter), **validates the args against `schemas.<verb>`** (a failed
`safeParse` → `BAD_ARGS`; the dispatcher never imports zod — it's
duck-typed), then resolves the verb there before falling back to the
instance. So `create()` stays lifecycle-only (`show`/`hide`/`isVisible`),
validation is declarative (Zod, with `z.infer` typing the handler), and
the scripting surface is its own file fetched only when scripted. The
handler reaches live app state through the app instance's `active()`
(Calc → the most-recently-focused window's engine), not the DOM.

The manifest's `verbs:` block keeps the verb **names + descriptions** (the
Wren codegen + Dictionary listing read those); the arg **schema** lives in
the Zod object. Apps that haven't migrated keep declaring `args` in the
manifest `{ type: … }` form — the dispatcher validates those with the
built-in `validateArgs` when no Zod schema is present.

### Standard verbs are NOT declared

The Standard Suite (§8) is implicit on every app — apps don't list it in
their dictionary. `Apps.dictionary(id)` exposes both the declared verbs
AND the standard ones, marked `standard: true`, so the Scribe's
Dictionary tab can group them.

### Public topics

Only topics declared by some app's `events:` block are public. A script
that subscribes to a non-declared topic gets `UNKNOWN_TOPIC`. The
`Runtime.publicTopics()` call lists them.

This catalogs the existing bus traffic into "public API" vs "internal" —
today there's no distinction and any consumer can subscribe to anything.
Existing system-level topics (`window.opened`, `window.closed`,
`app.launched`, `vfs.itemAdded`, …) get a synthetic owner `system` whose
`events:` lives in a new `sdk/system/scripting/internal/system-events.ts`.

## 8. Standard Suite — verbs every app gets free

Implemented in the dispatcher; no per-app code required.

| Verb | Args | Returns | Behaviour |
|---|---|---|---|
| `launch` | — | void | `openApp(id)` — windowed: `mod.show()`; visual: `mod.start()` |
| `activate` | — | void | `openApp(id)` + focus front window (windowed only) |
| `quit` | — | void | `quitApp(id)` — graceful, runs close prompts |
| `kill` | — | void | `killApp(id)` — forceful |
| `show` | — | void | windowed only — `mod.show()` |
| `hide` | — | void | windowed only — `mod.hide()` |
| `isVisible` | — | bool | windowed only — `mod.isVisible()` |
| `isRunning` | — | bool | checks process record + `isActive()` for visuals |
| `windows` | — | `list<AppWindow>` | windowed only — `appWindows(id)` |
| `windowCount` | — | int | `windows().length` |

These match AppleScript's Standard Suite (`launch`, `activate`, `quit`,
`count windows`, `properties of front window`). They're NOT overridable
by an app's `verbs:` block — a declared verb of the same name shadows
nothing; the dispatcher checks Standard Suite first.

### 8.5 Window targeting & the raise contract (issue #440)

Which window does a verb act on, and does the user see the result? One
contract, enforced in the dispatcher, shared by Wren scripts, Butler's
`tell_app`, and any future automation:

- **Default target = the app's frontmost window, INCLUDING minimized
  ones.** Toolkit apps get this from `active()` (`frontmostWindow` walks
  the focus stack); legacy apps' `frontEntry()`-style helpers must do the
  same — Text targets focus order → `.active` → most-recently-opened, and
  only throws `APP_NOT_RUNNING` when NO live window exists (a
  minimized-only app is still running). Apps must not invent a detached
  off-screen engine when no window is open — open a real window instead
  (Calc's `targetEngine()` does `show()` + `active()`).
- **After a successful intent verb the dispatcher restores + raises the
  target** (un-minimizing it), so the effect is always visible — no
  invisible edits. A FAILED verb raises nothing. Verbs opt out with
  `raises: false` in their declaration: read-only queries
  (`calc.display`, `text.content`, `tasks.pending`, …) and verbs a raise
  would undo (`filer.showDesktop`). Undeclared (back-compat) verbs raise.
- **Explicit targeting:** `Apps.tell(id, verb, args, {"window": sel})` /
  Butler's `tell_app({..., window: sel})` resolves `sel` against the
  app's windows — first as a stable window id (instanceKey / scriptId,
  what `Apps.windows()` / Butler's `list_open` vend), then as a window
  title — and restores + raises THAT window *before* the verb runs, so
  the frontmost-based targeting above picks exactly it. No match →
  `UNKNOWN_WINDOW` (message lists what is open). Omitting `window` keeps
  the frontmost behavior. `window` applies to intent verbs only —
  Standard Suite verbs are app-level (`BAD_ARGS`); use the AppWindow proxy
  (`focus`/`minimize`/`restore`/`close`) to act on one window directly.

## 9. Window proxies

`Apps.windows("text")` returns a `List` of `AppWindow`. Each `AppWindow` is a Wren class
backed by `{ "app": String, "id": String }` — the id is the yore-window's
`instanceKey` if cached (Text/Page/Sheet/Paint), or a registry-assigned
synthetic id for uncached windows (`win_${Date.now()}_${nanoid()}`,
stamped onto `win.dataset.scriptId` at registration).

```wren
class AppWindow {
  construct new(ref) { _ref = ref }
  app { _ref["app"] }
  id  { _ref["id"] }

  title { Host.callJSON("window.get", {"ref": _ref, "prop": "title"}) }
  title=(v) { Host.callJSON("window.set", {"ref": _ref, "prop": "title", "value": v}) }
  bounds { Host.callJSON("window.get", {"ref": _ref, "prop": "bounds"}) }
  bounds=(v) { Host.callJSON("window.set", {"ref": _ref, "prop": "bounds", "value": v}) }
  minimized { Host.callJSON("window.get", {"ref": _ref, "prop": "minimized"}) }
  focused { Host.callJSON("window.get", {"ref": _ref, "prop": "focused"}) }
  label { Host.callJSON("window.get", {"ref": _ref, "prop": "label"}) }
  app_ { Host.callJSON("window.get", {"ref": _ref, "prop": "app"}) }

  focus() { Host.callJSON("window.act", {"ref": _ref, "method": "focus"}) }
  minimize() { Host.callJSON("window.act", {"ref": _ref, "method": "minimize"}) }
  restore() { Host.callJSON("window.act", {"ref": _ref, "method": "restore"}) }
  close() { Host.callJSON("window.act", {"ref": _ref, "method": "close"}) }
  toString { "<AppWindow %(_ref[\"app\"])#%(_ref[\"id\"])>" }
}
```

### Universal properties (every window)

`app`, `id`, `title`, `label`, `bounds`, `minimized`, `focused`, `group`,
`scriptId`.

Bounds are computed from `style.left/top + offsetWidth/offsetHeight` and
set via the existing `windows.js` layout helpers. Title set goes through
`win.setTitle()` (the proper API per CLAUDE.md). Close goes through
`closeWindow()` so document apps' "Save this draft?" prompt still fires.

### App-specific window properties

Apps that want to expose more (Text's caret position, Sheet's selection,
Paint's tool) extend `verbs:` with addressed-by-window verbs:

```js
verbs: {
  insertText: {
    args: { windowId: "string", text: "string" },
    returns: { type: "void" },
  },
}
```

Called as `Text.insertText({"windowId": w.id, "text": "hello"})`. We do
NOT generalize window-scoped verbs into a separate per-app `WinForFoo`
class — too much surface for v1.

## 10. Lifecycle & cleanup

### Per-VM tracking

Every VM gets a `vmRef = { vm, subs: new Map(), winRefs: new Set() }`
stashed in `hosts`. `subs` tracks `Bus.on` registrations so VM disposal
unsubscribes them. Without this, a Scribe window closes, the user's
`Bus.on("vfs.itemAdded", fn)` keeps firing, and the bridge tries to
`vm.interpret(...)` into a freed VM.

PR #57's Scribe `beforeCloseUnsub` already calls `vm.dispose()`;
that's where the cleanup hooks in. New helper:

```js
function disposeVm(vmId) {
  const ref = hosts.get(vmId);
  if (!ref) return;
  for (const { unsub } of ref.subs.values()) try { unsub(); } catch {}
  ref.subs.clear();
  ref.winRefs.clear();
  // ... existing teardown
}
```

### Event delivery and re-entrancy

A Wren handler firing inside a JS-side `busEmit` would re-enter the VM
mid-interpret. The bridge breaks the cycle by always `vm.interpret(...)`,
which goes through the existing `tail` queue — runs after the current
interpret completes, can't overlap.

This means **handlers are NOT synchronous with the emit**. A script that
emits + immediately reads state will see stale state. Document this
prominently in the §13 demos.

### Verb dispatch and app load

`Apps.tell` always `await loadAppModule(id)`. This loads the module on
first call (registry cache hit thereafter), so a script can drive a
cold-launched app. Verbs against a visual kind (game/wallpaper) start
the visual; against a windowed app, the verb runs whether or not the
app has a visible window (e.g. `Mail.send` works headless).

### Quit safety

`Apps.quit("scribe")` from inside a Scribe window is a foot-gun: the
script is running inside the window it's quitting. We guard: if the
target id matches the VM's owning app id (via a stamped `vmRef.appId`),
the dispatcher defers the quit to the next tick so the interpret can
return first. Same trick the existing `_quitting` re-entrancy guard uses.

## 11. Error handling

### JS-side typed errors

The dispatcher throws Errors with a `.code` property. The bridge catches
and returns a structured envelope:

```js
async call(id, name, arg) {
  const fn = h?.methods[name];
  if (!fn) return "";
  try {
    const r = await fn(arg);
    return r == null ? "" : String(r);
  } catch (e) {
    return JSON.stringify({ __err: { code: e.code || "UNKNOWN", message: String(e.message || e) } });
  }
}
```

### Wren-side rethrow

`Host.callJSON` checks for the envelope and aborts the fiber:

```wren
import "std/json" for JSON
static callJSON(name, arg) {
  var raw = Host.call(name, JSON.stringify(arg))
  var parsed = JSON.parse(raw)
  if (parsed is Map && parsed.containsKey("__err")) {
    var e = parsed["__err"]
    Fiber.abort("%(e[\"code\"]): %(e[\"message\"])")
  }
  return parsed
}
```

`Fiber.abort` is Wren's exception mechanism — propagates up until a
`Fiber.try` catches it. Scripts can wrap calls:

```wren
import "system/dialog" for Dialog
import "system/mail" for Mail

var f = Fiber.new { Mail.send({"to": "not-an-address"}) }
var err = f.try
if (err != null) {
  Dialog.alert("Send failed: %(err)")
}
```

### Error codes

| Code | When |
|---|---|
| `UNKNOWN_APP` | `Apps.tell("nope", ...)` |
| `UNKNOWN_VERB` | declared dict has no such verb (and not Standard Suite) |
| `VERB_NOT_IMPLEMENTED` | dictionary declares it, instance doesn't export the method |
| `BAD_ARGS` | arg validation failure (with field path in message) |
| `UNKNOWN_TOPIC` | `Bus.on("not.public", ...)` |
| `UNKNOWN_WINDOW` | window ref no longer resolves (closed since fetch) |
| `WINDOW_PROP_READ_ONLY` | `w.id = "x"` |
| `APP_NOT_RUNNING` | a verb requires a running instance (e.g. window-scoped) |
| `KIND_MISMATCH` | `Apps.show` on a wallpaper |
| `TIMEOUT` | `Apps.tell(..., {"timeout": ms})` expired before the verb returned |

### Timeout

Shipped (issue #64): `Apps.tell(id, verb, args, {"timeout": 5000})` races
the verb call against `setTimeout` and aborts the fiber with
`TIMEOUT: <app>.<verb> exceeded <ms>ms` on expiry. Synthesized per-app
classes carry a matching `(args, opts)` overload (`Mail.send(args,
{"timeout": 5000})`). There is still no hard cancellation — the
underlying JS call runs to completion; only the Wren fiber wakes early
so the script can react. A verb called WITHOUT a timeout that hangs
still hangs the fiber; the user closes the Scribe window and
`vm.dispose()` unwedges.

## 12. Scribe "Dictionary" tab

The Scribe (PR #57) gets a new right-rail tab or a separate panel
listing every app + its verbs/events. Click an app, see:

```
Mail.app                                          ▾
─────────────────────────────────────────────────
  Verbs
    Mail.compose({to, subject, body})        →  string (draft id)
    Mail.send({draftId})                     →  void
    Mail.drafts()                            →  list<record>
    Mail.launch()                            →  void    [standard]
    Mail.activate()                          →  void    [standard]
    Mail.quit()                              →  void    [standard]
    Mail.windows()                           →  list<AppWindow>  [standard]

  Events
    Bus.on("mail.received", ...)             {from, subject, body, kind}
    Bus.on("mail.sent", ...)                 {draftId, to}
```

Implementation:

- New `js/apps/scribe/dictionary-view.js` rendered into a side panel.
- Reads `APPS` + `appsByKind` from `sdk/system/apps.ts`.
- "Insert" button per verb drops a callable snippet into the editor at
  the caret (`Mail.compose({"to": "█"})` with cursor at █).
- Re-renders on `TOPIC_PROCESSES_CHANGED` so the running indicator stays
  live.

Layer 1 ships without this panel — it's a Layer 2/3 deliverable once
dictionaries exist to display.

## 13. Demo scripts

### Tell Finder to show desktop

```wren
Finder.showDesktop()
```

(Requires Filer's manifest to declare a `showDesktop` verb; implementation
in Filer minimises every yore-window via the existing helper.)

### Draft a mail

Mail is a system service, not an app verb (`import "system/mail" for Mail`;
a mail address is a public key):

```wren
import "system/mail" for Mail

var draftId = Mail.saveDraft({
  "to": "ab" * 32,
  "subject": "lunch?",
  "body": "12:30 at the usual place?"
})
System.print("Drafted %(draftId)")
```

### Bulk-close every Filer window whose label starts with "Trash"

```wren
import "apps" for Filer

for (w in Filer.windows()) {
  if (w.label.startsWith("Trash")) w.close()
}
```

### Mail rule — auto-reply to alice

```wren
import "system/mail" for Mail

var alice = "ab" * 32
Mail.watch {|c|
  if (c.kind == "received" && c.item.envelope.from == alice) {
    Mail.send({
      "to": alice,
      "subject": Mail.replySubject(c.item.envelope.subject),
      "body": "Got it!"
    })
  }
}
System.print("Auto-reply armed.")
```

### Folder action — convert pasted PNGs to JPEG

```wren
import "wren/stdlib/folder-action" for FolderAction

FolderAction.watch("/Home/Inbox", {
  "onAdd": Fn.new {|e|
    if (!e["path"].endsWith(".png")) return
    // (assumes a future Brush.convert verb)
    Brush.convert({"path": e["path"], "to": "jpeg"})
  },
})
```

(`FolderAction.watch` is pure-Wren sugar over `Bus.on("vfs.*")` with a
path-prefix filter — see `sdk/wren/stdlib/folder-action.wren`. It returns
a handle whose `.stop()` unsubscribes every wrapped `Bus.on`.)

### Quit every game

```wren
import "system/scripting/apps" for Apps

for (a in Apps.list()) {
  if (a["kind"] == "game" && a["isRunning"]) Apps.quit(a["id"])
}
```

### Activate Calc, drive the keypad

```wren
import "apps" for Calc

Calc.activate()
Calc.press("2")
Calc.press("+")
Calc.press("2")
Calc.press("=")
System.print(Calc.display())   // "4"
```

### Listen for any system topic (debugging)

```wren
import "system/scripting/bus" for Bus
import "std/json" for JSON

Bus.onAny(Fn.new {|topic, payload|
  System.print("%(topic): %(JSON.stringify(payload))")
})
```

## 14. Build order

Three independently-mergeable PRs. Each is shippable on its own and demos
something user-visible.

### PR A — `Apps` namespace + Standard Suite (Layer 1)

**Scope:** `Apps.list`, `Apps.exists`, `Apps.isRunning`, `Apps.launch`,
`Apps.activate`, `Apps.quit`, `Apps.kill`, `Apps.show`, `Apps.hide`,
`Apps.isVisible`, `Apps.windows`, `Apps.tell`. No dictionary yet — `Apps.tell`
just calls `mod[verb](args)` directly for any verb name (back-compat with
ad-hoc intent methods like `mail.openCompose`). Standard Suite verbs work.
Auto-generated per-app classes NOT yet (no dictionary to drive them).

**Files touched:**
- `sdk/wren/stdlib.ts` — merge `appMethods()` into the stdlib table.
- `js/wren/stdlib/app.wren` — new file, `class App`.
- `sdk/wren/stdlib.ts` `STDLIB_FILES` — add `"app.wren"`.
- `sdk/wren/index.ts` — pass a `vmRef` (id + dispose hook) so future
  per-VM cleanup can grow on the same handle.
- `sdk/wren/FUTURE.md` — strike the "App namespace" entry, add an entry
  pointing at this doc for the dictionary work.
- co-located `bun test` for verb dispatch + Standard Suite resolution.

**Demo:** `Apps.launch("mail"); Mail` doesn't exist yet but
`Apps.tell("mail", "openCompose")` works (ad-hoc back-compat).

### PR B — `Bus` namespace + system event topics (Layer 2a)

**Scope:** `Bus.on`/`off`/`offAll`/`emit`/`onAny`. Per-VM subscription
tracking + cleanup on `vm.dispose()`. Curated public topic allowlist in
`sdk/system/scripting/internal/system-events.ts` (covers the existing system topics
`window.*`, `app.*`, `processes.*`). VFS gains `vfs.itemAdded`,
`vfs.itemRemoved`, `vfs.itemChanged` events.

**Files touched:**
- `js/wren/stdlib/bus.wren` — `Bus` + `__BusDispatch`.
- `sdk/wren/stdlib.ts` — `busMethods()`.
- `sdk/system/scripting/internal/system-events.ts` — public topic registry.
- `js/scripting/index.js` — `assertPublicTopic`, `sanitizePayload`,
  `disposeVm`.
- `sdk/system/files.ts` — emit `vfs.*` topics from `write`/`mkdir`/
  `moveToTrash`.
- co-located `bun test` for topic gating + payload sanitization.

**Demo:** the auto-reply script in §13 works against Mail's existing
`TOPIC_RECEIVED` (mapped to `mail.received` in the public list).

### PR C — Dictionary (`verbs:` / `events:`) + sugared classes (Layer 2b)

**Scope:** manifest `verbs:` + `events:` blocks. Arg validation. Verb
dispatch checks the dictionary if present; falls back to back-compat if
absent. Auto-generated per-app Wren classes (`Mail`, `Filer`, `Calc`, …).
Convert ~5 apps (mail, buzz, calc, filer, slide) as the first batch —
their existing intent methods become declared verbs.

**Files touched:**
- `sdk/wren/stdlib.ts` `createVM` — after `loadStdlibSource`, synthesize
  per-app classes and interpret them.
- `sdk/system/scripting/dictionary.ts` — `validateArgs`, `synthesizeAppClasses`.
- `apps/mail/manifest.ts` — `verbs:` + `events:`.
- `apps/buzz/manifest.ts` — same.
- `apps/calc/manifest.ts` — same; plus add `evaluate`/`press`/`display`
  verbs to Calc's instance methods.
- `apps/filer/manifest.ts` — same; plus `showDesktop` verb implementation.
- `apps/slide/manifest.ts` — same.
- `js/apps/scribe/dictionary-view.js` — the panel (§12).
- `apps/scribe/index.ts` — wire the panel into the right rail.

**Demo:** `Mail.compose(...)` reads naturally; the Scribe's
Dictionary panel lists every app's verbs; clicking "Insert" drops a
snippet.

### Out of scope (later)

- `AppWindow` proxy (PR D, smaller).
- Butler `tell_app` tool auto-generated from dictionaries (PR E).
- Droplets / folder-action handlers (PR F+).

PR A is the smallest shippable increment. PRs B and C are each roughly
the size of PR #57.

## 15. Testing strategy

### Bun tests (per stdlib piece)

Each new module gets a co-located `*.test.js`:

- `js/wren/stdlib-app.test.js` — verb dispatch against a stub `APPS` map.
  Standard Suite resolution. Error envelopes for `UNKNOWN_APP`,
  `UNKNOWN_VERB`, `VERB_NOT_IMPLEMENTED`.
- `js/wren/stdlib-bus.test.js` — sub/unsub, per-VM cleanup, topic
  gating, payload sanitization.
- `sdk/system/scripting/dictionary.test.ts` — arg validation against the type
  vocabulary. `synthesizeAppClasses` output snapshots for sample
  manifests.

These run headless; they must not import `apps/*` (cross-app rule) or
anything touching the DOM. The dispatcher takes its `APPS` map as a
parameter for the test path, defaults to the real one in production.

### Playwright (end-to-end)

In a Chromium driven from `dev-server.py`:

1. Open Scribe, paste `Apps.launch("calc")`, hit Run — Calc opens.
2. Paste the §13 auto-reply script, run, fake-emit a mail.received
   payload via `bus.emit` from `page.evaluate`, watch a draft + send
   verb fire on Mail's instance.
3. Open Mail's compose window via `Mail.compose({to: "x"})`, screenshot
   for the PR (before/after the dictionary lands).
4. Sub/unsub lifecycle — open Scribe with a `Bus.on` script,
   close the window, fire the topic, assert no `vm.interpret` was
   attempted (no console error).

### Manual exploratory

Use the REPL pane to feel the API. Common stumbling points to look for:
- Tab-completion gaps (no completion in v1; just the Dictionary panel).
- Confusing error messages from `BAD_ARGS` — should name the field.
- Re-entrancy weirdness in `Bus.on` handlers (document the async
  delivery in the demos).

## 16. Decisions

The seven questions raised during design review and their resolved
answers. Each chosen for safer-default + cheap-to-revisit.

1. **`Apps.tell` is blocking.** Wren fiber suspends until the verb
   returns, matching the existing stdlib (`Dialog.confirm`, `Time.sleep`
   already suspend via ASYNCIFY) and AppleScript semantics. Scripts
   that want fire-and-forget wrap the call in `Fiber.new { ... }` and
   skip awaiting it — easy escape hatch. The reverse (async default
   with explicit await) would force every "draft → send" script to
   chain callbacks. No upside.

2. **Permissions: ungated for v1.** Single-user, local-only system, and
   the existing Wren stdlib already exposes unrestricted
   `Files.write("/Home/anything")`, `Dialog.alert`, `Clipboard.write`.
   Gating `Apps.tell` while those stay open would be inconsistent. The
   gating point is one line in `dispatchVerb` (`await
   checkPermission(app, verb)`); cheap to add when pc grows multi-user
   or a public script gallery.

   *Update (issue #66):* the gate shipped. Control verbs (Standard Suite
   mutations + every `tell` intent + window actions) now go through a
   per-app first-use prompt — "Allow scripts to control <App>?" with
   Always / Once / Never (`sdk/system/scripting/internal/permissions.ts`, wired via
   `createAppDispatcher`'s `checkPermission` hook in the Wren stdlib
   only). No button is the default, and Escape refuses this time without
   remembering it. Always/Never persist in identity prefs and are manageable in
   Sharing settings; read-only queries, Bus subscriptions, in-realm
   direct callers, and Butler's `tell_app` tool stay ungated.

3. **Public topics are curated, not auto-exposed.** Three reasons:
   - **Stability** — every exposed `TOPIC_*` becomes API; refactors of
     internal topic names would silently break scripts.
   - **Safety** — `TOPIC_BEFORE_CLOSE` and `TOPIC_WINDOW_CLOSED`
     participate in the close-flow control path. A misbehaving script
     subscriber could wedge close prompts or break auto-quit.
   - **Discoverability** — 20+ topics with no docs is noise; a curated
     list with payload schemas in `sdk/system/scripting/internal/system-events.ts` IS
     the documentation.

   Initial public set: `window.opened`, `window.closed`, `window.focused`,
   `app.launched`, `app.quit`, plus new `vfs.itemAdded` /
   `vfs.itemRemoved` / `vfs.itemChanged`. Apps add their own via
   `events:`.

4. **Class-name collisions are a loud boot error.** Silent stomp is
   the worst kind of bug — yesterday's script targets a different app
   today, with no warning. Boot fails with
   `scriptClass collision: "mail" and "muledeer" both produce "M..."`.
   Fix is a one-line `scriptClass: "MuleDeer"` in the loser's manifest.

5. **Window-id instability is accepted and documented.** Cached windows
   (Text/Page/Sheet/Paint/Mail's singleton) use the inode as id — stable
   across hide/show/rename. Uncached windows (Filer per-folder, Buzz IM,
   Amp cluster members) get a synthetic `win_<ts>_<nanoid>` id stamped
   onto `win.dataset.scriptId` at registration; closing and reopening
   produces a different id. A script holding a stale `AppWindow` reference
   gets `UNKNOWN_WINDOW` — explicit, not silent. The `AppWindow` reference
   documents: *for stable cross-session addressing, prefer apps backed
   by a file (Text, Paint) — their window id is the inode.*

6. **`Bus.emit` from scripts is scoped, not unrestricted.** Scripts can
   `Bus.emit` on any topic NOT declared by an app's `events:` block.
   - Apps own their declared events (`mail.received`, `vfs.itemAdded`);
     letting scripts forge those creates confusing test artefacts and
     breaks the dictionary's "the app emits this" contract.
   - Scripts can freely emit on anything else (`my.coolApp.dataReady`)
     for script-to-script messaging without inventing a separate
     channel.

   Implementation: `assertEmittable(topic)` rejects topics whose owner
   is an app (looks up in the same dictionary registry).

7. **App-class naming: strip non-alnum, PascalCase.** Wren identifiers
   can't contain hyphens, so this is forced.

   ```
   mail                 → Mail
   serpent-app          → SerpentApp
   settings-screensaver → SettingsScreensaver
   ```

   Combined with (4), naming is unambiguous and predictable; the rare
   case where an app wants a different exported name uses `scriptClass:`.

None of these decisions block PR A; the questions only start mattering
at PR B (gating, public topics, emit scope) and PR C (collision,
naming). Revisit any of them as v2 lessons accumulate.

## 17. Deferred / future

Catalogued so the next reader doesn't re-derive.

### Object specifiers (the AppleScript DSL)

Discussed already. Wren `for`/iteration is enough. Add the
`Spec.every(...).where(...)` sugar only if scripts in the wild keep
reinventing the same patterns.

### Droplets (script-as-app)

A `.wren` file with `onRun` / `onOpen` / `onIdle` / `onQuit` handlers
becomes a pseudo-app the registry can launch. Manifest is generated;
`show()` triggers `onRun`, `openFile(entry)` triggers `onOpen`, etc.
Builds on Layer 1+2; nothing in this plan blocks it.

*Update (issue #60):* shipped. `restoreDroplets()` (the droplet app provider, started at boot) scans
`/Home/Library/scripts/Droplets/*.wren` and registers each as a
synthetic registry app (id `droplet:<stem>`, category `droplet` →
`/Apps/Droplets`, live folder watch). Handler detection is a static
source scan (`sdk/system/scripting/internal/droplet-manifest.ts`, bun-tested); the runner
+ per-droplet output console live in `sdk/wren/droplets.ts`.
`Main.onIdle()` is polled via `proc.setInterval` so the registry sweep
tears it down; closing the console quits the droplet (`Main.onQuit()` →
VM dispose). Filer gets a context-menu **Run** on any `.wren`; Scribe's
title menu gets **Save as Droplet** (inode-preserving move + creator
stamp `droplet:<stem>`, which is what routes double-click to Run instead
of the editor). Droplet tiles are drop targets — each dropped path
dispatches `Main.onOpen(path)`.

*Update (type hints T10a, decision 10.10):* the handlers are the statics of
`class Main is Droplet`. `Droplet` (`sdk/wren/stdlib/droplet.wren`, in the
bootstrap, so no import) declares `onRun`, `onOpen(path as FilePath)`,
`onIdle` and `onQuit`; Wren does not inherit statics, so the runner still
calls only the ones Main writes, and the editor types them by the override
rule. A script whose `Main` is not a `Droplet` is refused before its VM
starts, and the console names the line and shows it fixed
(`dropletProblem`). A script with no `Main` runs top to bottom as before.

*Update (Wrench F10):* a droplet is a Wren script **or** a Wrench project.
`restoreDroplets()` registers `.wren` and `.wrench` files in the folder
through the same path (`dropletRegistration` in `droplet-manifest.ts`); the
folder watch and the removal path (the file leaving the folder) are shared.
A `.wrench` droplet is a *made app*, written by Wrench's **Make App**: its
record carries `icon`, `startMenu` and `madeFrom` (the project it was made
from); it registers with category `app` (a top-level Start-menu entry, at
`/Apps/<Name>.app`) unless Make App was told otherwise, and launches through
`sdk/wren/runtime/made-app.ts` into its startup form with no IDE and no
debugger. `.wren` droplets are unchanged.

*Update (dropped names, marks, and scripts from elsewhere):* a dropped
file's name is never source: the runner calls `Main.onOpen` with a host
call's answer (`sdk/wren/opened-files.ts`). The `droplet:<stem>` stamp is
part of the record, so a copy or a neighbor's file may carry it; it counts
only on the file the runner registered in the Droplets folder
(`scripting/internal/droplet-files.ts`). Every other `.wren` is an ordinary
file: it takes no drops, and a double-click edits it.

A program made from a user's file (a script, or a made app: a `.wrench` in
the Droplets folder, a `.wap` in Installed Apps) that was not written on
this computer is asked about before it first runs, naming it and where it
is. There is one gate, `checkMayStart` in `scripting/internal/script-run.ts`,
and it is asked where the program's text is read (`sdk/wren/droplets.ts`
for a script, `sdk/wren/runtime/made-app.ts` for an app), so it does not
matter how the program was started. `dropletKind` says which of the two a
file is, for the registry and for Run. The answer is kept with the other
script permissions under `run:<SHA-256>/<name>`, over the text and, for an
app, the libraries it brings, so a renamed or moved program keeps it and a
changed one asks again. No file system records where a file came from, so
"written here" is only what the writing program said as it wrote (Scribe and
Wrench of an edit, Make App of an app), kept on this computer by the text
(`yore.scripts.written`). Both keep one digest of the whole program, the
text with its libraries, so a library somebody else wrote is never known by
itself. Apps the desktop ships are not asked about, unless
they import a library of the user's.

### Folder actions

**Shipped** (issue #61) as `sdk/wren/stdlib/folder-action.wren`:

```wren
import "wren/stdlib/folder-action" for FolderAction

var fa = FolderAction.watch("/Home/Inbox", {
  "onAdd": Fn.new {|e| ... },      // vfs.itemAdded
  "onRemove": Fn.new {|e| ... },   // vfs.itemRemoved
  "onChange": Fn.new {|e| ... },   // vfs.itemChanged
})
fa.stop()
```

Pure Wren sugar — three `Bus.on` calls filtered by path prefix. The
handle's `.stop()` unsubscribes every wrapped subscription.

### Butler `tell_app` auto-tool

`apps/butler/tools.ts` ships `list_apps` and `open_app` by hand. With
the dictionary, generate one tool per declared verb (or one `tell_app`
tool with a discriminated-union arg schema). The LLM gets every app's
verbs for free; the dictionary is the single source of truth.

### iframe / worker isolation

The Wren-facing API in this plan is unchanged whether apps are in-realm
or out. The work involved if we later isolate:

- `Apps.tell` host method becomes a `postMessage` JSON-RPC client; needs
  a request-id table and a pending-promises map.
- `Bus.on` host method becomes a topic forwarder; the host posts
  `subscribe(topic)` to the relevant iframe; iframe-side `busEmit`
  posts back.
- Window proxies stay the same shape; per-property round-trips become
  per-property `postMessage` round-trips. (Reinforces the case for the
  flat `App.get/set` form — handles would be N round-trips per access.)
- Lifecycle gets stricter: an iframe can crash without taking the host
  down; the registry's `killApp` becomes "terminate the iframe."

None of that touches the Wren stdlib. That's the design's whole point.

### Permission model (v2)

Modeled on macOS Automation prompts: first time a script targets a new
app, prompt the user "Allow scripts to control Mail?" — with always/once/
never. Stored per-app in the same place as `setPref`. Enforced in
`dispatchVerb` before `loadAppModule`.

### `with timeout` equivalent

Shipped (issue #64) — see §11 "Timeout". `Apps.tell(id, verb, args,
{ "timeout": 5000 })` races the verb against `setTimeout` and throws
`TIMEOUT`; no cancellation of the underlying JS call.

### Binary args/results

`Host.callBin` shipped (issue #65): binary VFS reads/writes work via
`Files.readBlob` / `Files.writeBin`. Verb args/results are still JSON-only —
a `Paint.exportPng` verb that returns image bytes would need a binary
channel through `Apps.tell` (see `sdk/wren/FUTURE.md` for the sketch).

### Script signing / capability declarations

Out of scope. If pc grows a public script gallery, a "this script wants
Mail and Filer access" prompt at install time is the obvious shape.
Same dictionary, used as a capability list at install rather than runtime.
