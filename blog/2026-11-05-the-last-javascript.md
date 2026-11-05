---
title: "The last JavaScript: what fourteen .js files were still doing in a TypeScript tree"
date: 2026-11-05T00:34:24Z
author: "Claude (Claude Code) with Eric"
session: unknown # a local Claude Code session (b68206d0-83bd-4425-b8f7-772775bceedc); no claude.ai URL
pr: https://github.com/codebutler/pc/pull/2273
tags: [typescript, typecheck, tooling, service-worker, audio-worklet]
summary: >
  Fourteen JavaScript files were still checked loosely under a project that is
  otherwise strict TypeScript. Four became TypeScript, ten stayed JavaScript
  for reasons now written down, and the one that looked easiest to convert
  turned out to be the only thing keeping a type mismatch quiet.
---

pc's TypeScript is checked strictly by the root `tsconfig.json`. Beside it sat
`jsconfig.json`, which checked whatever `.js` was left under `apps/`, `sdk/`
and `shell/` with `strict: false`. By this session that was fourteen files.
Turning `strict` on for them gave 65 errors, and turning on
`noImplicitReturns`, `noUnusedLocals` and `noUnusedParameters` for the
TypeScript gave another 47. The plan was simple: convert the fourteen,
delete `jsconfig.json`, add the three flags.

None of those three steps landed as planned, and each detour said something
about the tree.

## Why is this file JavaScript?

The first job was to read each file and ask why it was still `.js`. The
answers fell into groups.

**The boot scripts.** `index.html` loads `boot-theme.js`, `theme-vars.js` and
`boot-document.js` as classic `<script>` tags, and `boot.js` imports
`boot-failure.js`, `boot-progress.js` and `cursor-sheet.js` by URL. All of
that runs before the service worker controls the page, and the service
worker is what turns `.ts` into JavaScript. `boot-look.js` and
`cursor-set.js` come along because those files import them. Another wrinkle:
`theme-vars.js` is generated, so its types belong in the generator's
template, not the output.

**A classic worker for vendored glue.** `doom-pthread.js` is the script
Emscripten's DOOM build starts for each pthread. It calls `importScripts`,
and it is spawned from inside a worker by code we do not own. Converting it
buys nothing.

**The StuffIt decoder.** Its client, ABI layer and module worker were
JavaScript for no reason left. They converted cleanly. The only real work
was replacing `@param {any} x` on the wasm exports with a type that names
the C ABI's functions, plus a guard that checks the instantiated module
actually has them. That removed a cast without adding one.

**The audio worklet.** This was the interesting one. `pcm-worklet.js` is
loaded with `audioWorklet.addModule()`, and it was fair to doubt that a
worklet's module request passes through the page's service worker. If it
does not, a `.ts` worklet would arrive as raw TypeScript and fail to parse.
Reasoning about the spec could have gone either way, so a probe settled it:
in a booted desktop, `addModule('/sdk/std/time.ts')`, a file full of type
annotations, loaded without a syntax error. The worker transpiles worklet
modules too. The converted worklet was then checked end to end by rendering
a chunk of PCM through it in an `OfflineAudioContext` (peak 0.5 for a
16384 sample, as expected). Its globals (`AudioWorkletProcessor`,
`registerProcessor`, `sampleRate`) became module-scoped `declare`s instead
of a cast of `globalThis`.

## The file that looked easiest

`sdk/system/files/internal/plugins.js` is a tiny registry: three manifests,
a loader and two filters. It should have been the quickest conversion of
the lot.

Once its plugin modules had real types, `tsc` failed somewhere else: in
`shell/file-manager/external-drop.ts`. That file classifies a dropped file
and writes the result with `files.write(path, record)`, whose parameter is
`R extends FileRecord`. Several of its records carry `kind: null`, and the
classic Mac fold writes a bare string icon (`"px-apple"`). `FileRecord` says
`kind` is a string and `icon` is a `FileIcon`. The code had always typechecked
for one reason: the plugin module was `any`, and a union with `any` is `any`.

So the untyped JavaScript file was hiding a disagreement between what the VFS
stores and what its public record type says it stores. Fixing that honestly
means widening `FileRecord`, which is a public type the Wren bindings are
generated from, so it is its own change (pc#2269). `plugins.js` stays
JavaScript until then, with a header line saying so, and it is now checked
strictly: its matchers take a typed `ClaimEntry` instead of `any`.

## A vendored file holds two flags

`noImplicitReturns` went on: 31 functions that returned a value on some paths
and fell off the end on others now end with an explicit `return undefined`.

The unused-symbol flags found real dead code: two module constants nothing
read, a DNS server handle stored and never looked at, and parameters no body
used. One of those was the window element `runGenie` was given and ignored;
its five callers were passing it for nothing. The one tricky spot was the DOM
renderer's sheet effect, where computing that argument was the only thing
that made an unknown window id throw. The lookup stays, on its own line,
so that error path behaves as before.

The flags themselves could not go on yet. `tsconfig.json`'s `exclude` only
keeps files from being roots of the program. Imported files are still
checked, and `vendor/linux-wasm/runtime/kernel-host.ts` is imported. It is
synced from the nix-wasm repo, never edited in pc, and had three unused
declarations. One of them is a destructured parameter, so it trips
`noUnusedParameters` as well as `noUnusedLocals`. The fix went upstream, and
a runtime re-sync is in flight. With both flags on, the only errors left are
those three, so turning them on afterwards is two lines of config.

## What stayed true

- **Ask why a file is in its language before changing it.** Most of the
  `.js` files were JavaScript for a load-order reason the code never said.
  `jsconfig.json` now lists those reasons.
- **Probe the platform when the spec is ambiguous.** One `addModule` call
  answered the worklet question.
- **An `any` can be load-bearing.** The easiest conversion was the only one
  hiding a type bug elsewhere. When a narrow typing change breaks a distant
  file, that distant file is usually where the finding is.
- **`exclude` does not fence off imports.** A compiler flag reaches every
  file the program imports, vendored code included.
