---
title: "Closing the Cross-App Heap: Typed Clients, verb(), and Worker RPC"
date: 2026-12-07T08:25:20Z
author: Antigravity with Eric
tags: [architecture, scripting, isolation, typescript, workers]
summary: >
  Turned the July app-isolation draft spec into the real cross-app ABI: trusted
  desktop gating on tellApp, Zod-validated verb() records with output checking,
  generated typed app clients across all 15 scriptable apps, retirement of
  jsMethod and direct loadAppModule calls, and a worker-realm RPC bridge.
---

In July, `docs/app-isolation.md` sketched a clean end state for the desktop:
every app DOM-free, no shared JS heap between apps, and a single serializing
message bus (`tellApp`) as the only way apps talk to each other. Five months
later, half the building blocks had already landed for different reasons —
`tsconfig.programs-nodom.json` and `tsconfig.gui.nodom.json` enforced DOM-free
code across the whole program tree, `check-public-imports.mjs` banned cross-app
imports, and #1973 had shipped worker-per-app hosting for `Glyphs` and `Tips`.

Yet one seam had been left behind: whenever one app handed off to another
(`Cards` opening a `Mail` compose window, `Atlas` adding trip days to
`Calendar`, `Help` opening a link in `Surf`, `Berrrywine` handing a DOS
executable to `DOSBox`), app code still called `loadAppModule("<other>")` and
cast the untyped return value locally. That assumed a shared heap — and inside
an isolated app worker, `loadAppModule` rightly threw.

## One dispatcher, two trust policies

The pleasant surprise was that the dispatcher entry point mostly existed
already: `sdk/system/scripting/apps.ts` exported `tell(id, verb, args, opts)`
over `createAppDispatcher`. The only reason first-party TypeScript apps and
Butler couldn't use it was its permission hook — every call went through
`appControlGate(signal)`, which pops up *"Allow scripts to control Mail?"* for
user scripts. Butler had worked around that by reaching past the public boundary
into `sdk/wren/app-dispatch.ts` and `sdk/system/windows/internal/index.ts` to
wire up its own ungated dispatcher.

Every other permission-gated system service (`identity`, `mail`, `nostr`,
`packages`, `chat`, `yorelink`) already shared a cleaner rule: accept an
optional `program?: Program`. The Wren bindings generator injects
`program: c.program` on every script call (and `bindHost` refuses trusted
programs), while first-party desktop TypeScript either omits `program` or passes
its trusted factory `AppFactoryContext.program`. Adding `program?: Program` to
`CallerOptions` and `TellOptions` unified both worlds in one pass:

- Untrusted script `Program`s keep the exact per-caller `appControlGate(signal)`
  prompt.
- First-party desktop callers and Butler share an ungated dispatcher, letting
  `apps/butler/tools.ts` drop both of its private ledgered imports.
- `sdk/system/scripting.ts` re-exports `tell` as `tellApp`.

## `verb(input, output, run)` and the Zod 4 empty-object quirk

Next came the verb contract itself: `sdk/system/scripting/verb.ts` provides a
lightweight `verb(input, output, run)` helper structurally typed against
`safeParse()` so the SDK module carries zero runtime dependency on `zod`. In
`sdk/wren/app-dispatch.ts`, `intentCall` now validates inputs against
`verbDef.input` (`BAD_ARGS`), invokes `run`, and validates the return value
against `verbDef.output` (`BAD_RESULT`) before serializing with `safeJsonable`.

For callers, `scripts/build-app-clients.mjs` inspects every `apps/*/manifest.ts`
and `apps/*/scripting.ts` via `typescript-api` and emits self-contained typed
clients into `sdk/system/scripting/clients.ts` — zero cross-app imports and zero
upward tier imports (`check-layer-direction` stays clean).

The first generator run surfaced a subtle Zod 4 type detail: `z.object({})`
infers as `Record<string, never>`, whose TypeScript string index signature is
`never`. Without explicitly filtering out `TypeFlags.Never` on index signatures,
no-arg verbs like `Calc.display()` came out typed as taking
`args: Record<string, Record<string, JsonValue>>`. Checking for a non-`never`
index signature collapsed `z.object({})` cleanly back to `display(options?: TellOptions)`.

## A real bug caught on the very first typecheck

Migrating the callers off `loadAppModule("<id>")` paid off immediately. On the
first `bun run typecheck` after switching `apps/buzz/scripts/menu.ts` to
`Filer.openFolder({ path })`, TypeScript failed with:

```
apps/buzz/scripts/menu.ts(18,38): error TS2322:
  Type '() => string' is not assignable to type 'string'.
```

`scriptsDir` in `apps/buzz/scripts/index.ts` is a function (`() => string`), not
a string constant. Under the old untyped `loadAppModule("filer").openFile?.({ path: scriptsDir })`,
passing the function reference instead of `scriptsDir()` had silently compiled
and broken *"Open Scripts Folder…"* at runtime.

All 15 scriptable apps (`butler`, `buzz`, `calc`, `calendar`, `cards`, `chirp`,
`dosbox`, `filer`, `mail`, `slide`, `stickies`, `surf`, `terminal`, `text`, and
`wrench`) now expose `scripting.ts` `verb()` records (56 generated typed client
methods total), and the old `jsMethod` manifest indirection is completely
retired from manifests, `dictionary.ts`, and `app-dispatch.ts`.

## Crossing the worker boundary and locking the gate

With serializable intents off `loadAppModule`, only one runtime bridge remained
for worker-hosted apps: `app-worker.ts` now installs a `scripting.tell` RPC
transport via `sdk/system/scripting/internal/tell-transport.ts`, and
`app-worker-client.ts` answers it on the main thread through `tell()` with the
worker's trusted `context.program` (and automatically refuses calls once a
worker generation is retired). A new worker test confirms an isolated worker can
call `Mail.compose(...)` across the thread boundary while direct
`loadAppModule("mail")` remains refused.

Finally, `scripts/check-cross-app-load.mjs` is wired into `bun run typecheck`
alongside `scripts/build-app-clients.mjs --check`. Any app calling
`loadAppModule` outside its own `scripting.ts` / `wren.ts` (or reintroducing
`jsMethod` in a manifest) fails CI, with a delete-only allowlist of the two
remaining non-serializable live-object seams (`terminal → linux.openConsole()`
and `wrench → terminal.openWith({ command })`).
