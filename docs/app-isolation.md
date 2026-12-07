# Spec: inter-app isolation + the cross-app ABI

**Issue:** #2712
Status: **implemented** · Owner: Eric · Supersedes the ad-hoc cross-app patterns in
`CLAUDE.md` ("No cross-app imports" / "launching another app") and extends
`docs/cross-app-scripting.md`.

This spec defines the end state where **every pc app is isolated from every
other app**, and the single contract they talk through. It also defines the
incremental migration to get there without breaking the running desktop.

---

## 1. Goal & north star

**Each app is fully sandboxed from every other app.** No shared JavaScript heap,
no reaching into another app's objects. The runtime boundary is **serializable
message-passing only** — an app cannot hand another app a live object, a DOM
node, or a function closure; only JSON-able data crosses.

This is the natural conclusion of two threads already in the codebase:

- The **cross-app scripting layer** (`sdk/wren/app-dispatch.ts`) — already a
  serializing, validating, gated message bus (`tell(id, verb, args)`), today
  used only by Wren scripts and Butler.
- The **capability-style toolkit** (`sdk/gui/`, the `WindowChrome` seam) — app
  code expressed against a typed interface; the toolkit owns the DOM and app
  code stays DOM-free (enforced by the no-DOM gate, `tsconfig.nodom.json`).

Sandboxing makes the message bus the *only* way apps interact, and makes the
capability boundary a *hard* runtime + compile-time wall rather than a
convention.

### Non-goals

- Sandboxing the app from the **host/OS** capabilities it's granted (that would
  be a host capability surface — a separate, additive concern; the earlier
  `Host` handle was removed with the SES exploration).
- Changing the in-app programming model (apps still use the fluent toolkit; what
  changes is what crosses *between* apps).

---

## 2. The single seam: the dispatcher

There are two cross-app mechanisms today; this spec collapses them to one.

| Mechanism | Where | Used by | Gating | Validation | Serialized |
|---|---|---|---|---|---|
| `dispatch.tell(id, verb, args)` | `sdk/wren/app-dispatch.ts` | Wren (`Apps.tell`), Butler | yes (opt-in) | yes | yes |
| `loadAppModule(id).method(args)` | app code | ~12 sites (see §6) | no | no | no |

The direct path is a parallel API that bypasses everything the bus provides and
**cannot exist under sandboxing** (there's no shared heap to call into). It goes
away.

**Decision:** the dispatcher is the only cross-app call path.

- Expose a JS-facing `tellApp(id, verb, args, opts?)` that wraps the *same*
  `createAppDispatcher` instance Wren/Butler use. One implementation, three
  callers (Wren, Butler, JS app code).
- `loadAppModule` itself stays — it's the dispatcher's internal lazy-load
  primitive. What's removed is **app code calling behaviour methods on the
  returned instance**.

```js
// before (Cards → Mail, direct):
const mod = await loadAppModule("mail");
if (!mod.isVisible()) await mod.show();
await mod.openCompose({ to, toName });

// after (through the bus):
await tellApp("mail", "compose", { to, toName });   // launch+show handled by the verb / Standard Suite
```

---

## 3. Verbs are the ABI

An app's cross-app surface is its **declared verbs** (`docs/cross-app-scripting.md`
§7) — nothing else is reachable from outside.

- "Intent methods" (`Mail.openCompose`, `Buzz.openIm`, `Surf.openUrl`,
  `Terminal.openWith`, …) stop being methods on the `create()` instance. They
  become **declared verbs whose handler lives in the app's `scripting.ts`**,
  exactly like calc's `press`/`display`/`clear`.
- The `jsMethod` manifest field (which mapped a verb name to a differently-named
  instance method) is **removed** — there's no instance method to map to.
- The `create()` instance keeps only **lifecycle** (`show`/`hide`/`isVisible`/
  `onQuit`/`openFile`) — and even those are reachable cross-app only through the
  Standard Suite verbs (§7), not by calling the instance.

Reference shape (calc, already shipped):

```ts
// apps/<id>/scripting.ts
export const schemas = { compose: z.object({ to: z.string().optional(), /* … */ }) };
export async function compose(args: z.infer<typeof schemas.compose>) { /* … */ }
```

```js
// apps/<id>/manifest.js
scripting: () => import("./scripting.ts"),
verbs: { compose: { description: "Open a new compose window…" } },  // name + description only
```

---

## 4. Validation & types (Zod)

**Decision:** arg validation is **Zod**, declared next to the handler; the
hand-rolled `validateArgs`/`typeMatches` (`sdk/system/scripting/dictionary.ts`) is
retired once every app is migrated.

### Verb shape: `verb(input, output, run)`

A scripting module exports `verbs: { <name>: verb(input, output, run) }`, where
`verb` is a thin record helper:

```ts
// sdk/scripting/verb.ts
function verb<I extends z.ZodType, O extends z.ZodType>(
  input: I, output: O, run: (args: z.infer<I>) => Promise<z.infer<O>>,
) {
  return { input, output, run };
}

// apps/calc/scripting.ts
export const verbs = {
  press: verb(z.object({ key: z.string().min(1) }), z.void(), async ({ key }) => { /* … */ }),
  display: verb(z.object({}), z.string(), async () => (await targetEngine()).display.get()),
  clear: verb(z.object({}), z.void(), async () => (await targetEngine()).clear()),
};
```

This is deliberately **not** `z.function().implement()`. `z.function` would give
the same input/output validation + a type-safe `run`, but in Zod 4 it's a
*function factory, not a `ZodType`* — it buries `input`/`output` inside the
factory, and everything below **introspects** the schema (typed clients,
Dictionary, codegen, Butler). The `verb` record keeps `input`/`output` as
first-class `ZodType`s while still typing `run` from them (the implementation
can't drift from the schema), and avoids `z.function`'s positional-tuple input
(our args are a single object). The dispatcher owns the parse, not a
self-validating callable.

- The dispatcher validates via `verbs.<name>.input.safeParse(args)` (duck-typed
  — the dispatcher never imports zod), maps a failed parse to `BAD_ARGS`, calls
  `run(parsed)`, and validates the result with `output.parse(...)` before
  serializing. (Calc currently ships the simpler `schemas` + separate-handler
  form; this `verb()` record is the target shape.)
- **Input validation is shape only.** Domain checks ("is this a *recognised*
  key") stay in `run`/app logic, so the schema never duplicates app data (e.g.
  calc's `LAYOUT`).
- **Returns** are both validated (`output`) and serializable per
  `sdk/system/scripting/internal/safe-jsonable.ts` (already the contract).
- The verb's **name + description** stay in the manifest (the Wren codegen
  `synthesizeAppClasses` and the Scribe Dictionary read those at boot); the arg
  + return **schemas** live in the `verb()` record. A `zodToArgMeta` adapter
  reads `verbs.<name>.input` (a plain `z.object` → `.shape`) for the Dictionary /
  snippets / Butler tool-list, loading the scripting module on demand.

### Typed clients for callers

`tellApp("mail", "compose", {…})` is stringly-typed — nothing checks that the
verb exists or that the args match. Callers get **typed wrappers** instead, so
it reads `Mail.compose({ to })` with full inference — the JS/TS mirror of the
Wren `Mail.compose({…})` classes `synthesizeAppClasses` already generates.

The wrapper splits into two layers, both sandbox-safe:

- **Runtime** = a thin `(args) => tellApp("mail", "compose", args)`. Pure
  `tell()`; no link to Mail's implementation.
- **Types** = `args: z.infer<typeof mailVerbs.compose.input>` via
  `import type { verbs as mailVerbs } from "../mail/scripting.ts"`. A type-only
  import is **erased at runtime**, so it adds a compile-time dependency only — no
  runtime cross-app coupling. The same `verb()` record is the single source for
  the callee's validation (`input`/`output`) and the caller's arg/return types
  (`z.infer<… .input>` / `z.infer<… .output>`).

**Decision: code-gen the clients** (over a hand-written `client.ts` per app).
The wrappers are mechanically derivable from the verb list + Zod schemas we
already write, so hand-writing duplicates the schema and drifts. A
`scripts/build-app-clients.mjs` emits a committed `js/apps/clients.ts` (typed
per-app objects: `Mail.compose`, `Surf.openUrl`, …) with a `check:app-clients`
CI gate — exactly the pattern of `synthesizeAppClasses` (Wren) and
`build-help-index` (`sdk-index.json`).

**Isolation guard:** the *only* permitted cross-app import is the generated
client's `import type` of another app's schemas. A lint rule enforces "no
cross-app **runtime** import; type-only is allowed" — the refined form of
CLAUDE.md's "No cross-app imports" rule (which today bans all of them).

---

## 5. No-DOM tsconfig — the per-app sandbox-readiness gate

Static enforcement that an app is DOM-free (and therefore sandbox-ready):

- **Host/toolkit code** (`sdk/gui/toolkit.ts`, `sdk/system/windows/toolkit-app.ts`, window-manager)
  is typechecked **with** `lib: [… "dom" …]` — it legitimately builds DOM.
- **Sandboxed app code** (`apps/<id>/*.ts`) is typechecked with
  **`lib: ["es2022"]`** (no `dom`/`dom.iterable`). Any `document`, `window`,
  `Element`, `HTMLElement`, `CSSStyleSheet`, `KeyboardEvent`, … becomes a hard
  compile error.

Verified: under no-dom, `view.ts`/`engine.ts` + `scripting.ts` have **zero** DOM errors of
their own — every error is in the toolkit/`gui-app` they transitively import.
So the no-dom gate passes the moment an app depends only on a **DOM-free
capability interface** instead of the DOM-building toolkit directly. That's the
same boundary sandboxing draws at runtime — the tsconfig is its compile-time
proof. We flip an app to the no-dom config as we migrate it.

The app-facing seam (`WindowChrome` in `sdk/gui/window-chrome.ts`, plus the
widget API) is expressed in DOM-free types. `WindowChrome.root` is opaque, and
widget trees cross through the typed `mountWidget` operation; native mount
ownership remains in the host renderer. The DOM-building compatibility toolkit
still consumes the opaque root internally while that implementation is retired.

---

## 6. Audit of the direct cross-app call sites

Every `loadAppModule(id).method()` call is removed or reclassified. Sites today
(`grep loadAppModule apps/*/*.js js/*.js`):

| Caller → target | Method | Class |
|---|---|---|
| cards → mail | `openCompose` | intent → verb |
| cards → buzz | `openIm` | intent → verb |
| chirp → surf | `openUrl`/`show` | intent → verb / lifecycle |
| help → surf | `openUrl`/`show` | intent → verb / lifecycle |
| linux → terminal | `openWith` | intent → verb |
| terminal → linux | `openConsole` | intent → verb (**check return**) |
| terminal → surf | `openUrl` | intent → verb |
| mail → cards | (lookup) | intent → verb |
| buzz → cards | (lookup) | intent → verb |
| wire → buzz | (lookup) | intent → verb |
| run-dialog → surf | `openUrl` | intent → verb |

Three buckets:
- **Intent** → becomes a declared verb (handler+schema in `scripting.ts`); caller
  uses `tellApp`.
- **Lifecycle** (`show`/`isVisible`) → already Standard Suite verbs (§7); caller
  uses `tellApp`/`Apps.<verb>`.
- **Live-object handoff** → the genuine exception. None obviously return live
  objects (all pass strings/records, return ids/void), but each must be
  confirmed during migration. `terminal.openConsole` is the one to verify
  (does it return a live console handle?). Anything that truly needs a live
  object can't cross a sandbox boundary and needs rethinking (e.g. a
  capability handle, or the two apps merging).

---

## 7. Lifecycle & the Standard Suite

`launch`/`activate`/`quit`/`kill`/`show`/`hide`/`isVisible`/`isRunning`/
`windows`/`windowCount` are already dispatcher-implemented Standard Suite verbs
(`sdk/wren/app-dispatch.ts` `STANDARD_VERBS`, `standardCall`). Direct lifecycle
calls (`mod.show()`, `mod.isVisible()`) fold into these — no per-app handler
needed.

---

## 8. Gating

`createAppDispatcher` takes an optional `checkPermission(id, verb, label)` hook,
wired only for Wren today (`sdk/system/scripting/internal/permissions.ts`); Butler and a JS
`tellApp` can omit it. **Open question:** is an app-originated `tell`
permission-gated like a user script, or is app-origin trusted? Likely a
distinct policy (apps are first-party; user scripts are not) — define the
`tellApp` caller's gating explicitly.

---

## 9. Sandbox mechanism

Out of scope to *decide* here, but the boundary above is mechanism-agnostic and
must support whichever lands:

- **SES Compartment** (explored earlier this cycle — boots clean under
  `lockdown()`), and/or
- **Worker / realm per app** (true heap isolation; message-passing is already
  the contract).

Either way the app receives a **host capability surface** (the `Host`/
`WindowChrome` seam, made DOM-free per §5) and reaches other apps only through
`tellApp` → the dispatcher. The capability surface is the additive companion
spec.

**Open questions:** returns-as-Zod (§4); whether the toolkit's render tree runs
host-side with the app sending a serialized view description, or the app runs
the toolkit against a proxied DOM-free `Host`; event/subscription delivery
across the boundary (`Bus`/`events:` today).

---

## 10. Migration plan

Incremental, app-by-app, desktop stays working throughout.

1. **Land the dispatcher seam.** Add `tellApp(id, verb, args, opts?)` over the
   shared dispatcher; define its gating policy (§8). Backward compatible — no
   caller changes yet.
2. **Per app, convert intents to verbs.** Move each intent method into the app's
   `scripting.ts` as a verb (handler + Zod schema); keep the old instance method
   as a thin shim that delegates, so existing callers keep working.
3. **Per caller, switch to `tellApp`.** Replace the ~12 `loadAppModule().method()`
   sites with `tellApp`. Remove each shimmed instance method once its callers are
   gone.
4. **Flip the app to no-dom** (§5) once it imports only DOM-free capability
   types — the compile-time proof it's sandbox-ready.
5. **Retire the legacy.** Delete `validateArgs`/`typeMatches`, the `jsMethod`
   field, and the "intent method on the instance" pattern from `CLAUDE.md`.
6. **Introduce the sandbox runtime** (§9) once apps are DOM-free and
   bus-only — the boundary is already drawn, so this becomes a hosting change,
   not an app-by-app rewrite.

### Shipped implementation
- **No-DOM compilation gates (§5):** `tsconfig.programs-nodom.json` (`scripts/check-programs-nodom.mjs`), `tsconfig.gui.nodom.json`, `tsconfig.std.nodom.json`, `tsconfig.calc.nodom.json`, and `scripts/check-app-nodom.mjs` enforce DOM-free and native-canvas-free program code across `apps/`, `shell/`, and `sdk/{std,gui,system,net,lib,wren}`.
- **Static isolation gates:** `scripts/check-public-imports.mjs`, `scripts/check-layer-direction.mjs`, and `scripts/check-cross-app-load.mjs` statically prevent cross-app imports, upward tier imports, direct cross-app `loadAppModule()` calls (with a delete-only 2-site live-object allowlist for `terminal → linux.openConsole()` and `wrench → terminal.openWith({ command })`), and any reintroduction of `jsMethod`.
- **Unified dispatcher seam & gating policy (§2, §8):** `tell()` (`sdk/system/scripting/apps.ts`, re-exported as `tellApp` from `sdk/system/scripting.ts`) routes desktop TypeScript callers (no `Program` or a `trusted` app-factory `Program`) through a shared trusted dispatcher while gating untrusted script `Program`s via `appControlGate(signal)`. Butler's `tell_app` uses `tellApp` directly.
- **Typed `verb(input, output, run)` contract (§4):** `sdk/system/scripting/verb.ts` + dispatcher input (`BAD_ARGS`) and output (`BAD_RESULT`) schema validation in `sdk/wren/app-dispatch.ts`. All 15 scriptable apps (`butler`, `buzz`, `calc`, `calendar`, `cards`, `chirp`, `dosbox`, `filer`, `mail`, `slide`, `stickies`, `surf`, `terminal`, `text`, `wrench`) expose `scripting.ts` `verb()` records, and `jsMethod` is retired from manifests, `dictionary.ts`, and `app-dispatch.ts`.
- **Code-generated typed app clients + CI gate (§4):** `scripts/build-app-clients.mjs` generates self-contained typed clients in `sdk/system/scripting/clients.ts` (15 apps, 56 verbs, zero cross-app imports) checked by `bun run typecheck` (`--check`). All serializable cross-app callers route through `sdk/system/scripting/clients.ts`.
- **Worker-per-app sandbox isolation (§9):** Worker-hosted apps (`sdk/system/apps/internal/worker/app-worker.ts` ↔ `app-worker-client.ts`) refuse `loadAppModule()` and route `tell()` / typed-client calls across the worker boundary via the `scripting.tell` RPC transport (`sdk/system/scripting/internal/tell-transport.ts`).
