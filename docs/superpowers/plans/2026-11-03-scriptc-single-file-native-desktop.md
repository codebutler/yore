# Single-file native desktop on scriptc — Implementation Plan

**Issue:** #2266

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the native macOS desktop as ONE executable, compiled ahead of time by scriptc. It runs from any directory with every filesystem write denied except its profile directory: no Bun, no adjacent libraries or resources, no extraction.

**Architecture:**
- Keep the toolkit, shell and services.
- Replace each Bun-only or browser-only mechanism with a host seam the native host binds (workers, FFI, storage, assets, sockets, serialization). The graph scriptc compiles then names only APIs it lowers.
- Native libraries become static archives linked into the executable.
- Assets, including every `.wasm`'s bytes, become one linked data object read through static FFI. Wasmtime compiles and runs those bytes through the static host library (D5); the build-time wasm translator is superseded.

**Tech Stack:**
- TypeScript;
- scriptc from Yore's fork `codebutler/scriptc` (pinned in Task 0.1);
- LLVM 22;
- Skia, SDL3, ANGLE, libdatachannel and SQLite as static archives;
- Bun stays the development runtime and the reference build.

**Spec:** this document. Evidence it argues from:
- `scripts/native/scriptc/README.md` (probe results);
- the 2026-11-03 survey below;
- PR #2213 (reactive engine port);
- scriptc's docs in the fork (`docs/content/docs`, `docs/content/limitations`), cited by path.

## Global Constraints

- **The fork rule.** scriptc changes go to `codebutler/scriptc` as PRs within the fork. Each lands with a corpus program that fails before and matches Node byte for byte after. Never contact `vercel-labs/scriptc`.
- **No app-specific hacks** in shared layers (CLAUDE.md). A seam never branches on an app id.
- **Honest gaps.** An engine or app that cannot ship in the single file is listed in `NATIVE_EXCLUDED` with its reason, never stubbed to look working.
- **Seams fail loudly.** One API, two hosts: every seam has a Bun binding and a scriptc binding. An unbound seam throws a named "unavailable" error and never falls back to a browser global (platform-layering rule 3). The Bun build stays the default until Phase 9's gate passes. It keeps the full `APP_TABLE` throughout.
- **No foreign-thread callbacks.** scriptc refuses workers in an executable that uses foreign-thread native callbacks (`limitations/native-worker-threads.mdx`). So no script callback is ever registered for a library thread. Native-thread events (audio, camera, RTC, sockets) are queued in the C shim and drained by the host's existing poll (`ys_host_poll`, the `scripts/native/desktop.ts` pump). FFI formats 2, 3, 4, 6 and 7 only; format 5 is banned.
- **Acceptance is measured,** never inferred from a compiler flag:
  - `otool -L` lists only libraries under `/usr/lib` (libSystem, libc++) and system frameworks;
  - the binary runs from an otherwise empty directory under `sandbox-exec`, denying writes outside the profile directory and reads of the checkout and of Yore's old caches.
- Every phase ends with lint, format, typecheck and targeted tests green. Phases that change rendering also need agent-browser and native screenshots compared against a reference build from `main`.

## Survey (2026-11-03)

**Type-check.** `scriptc coverage scripts/native/desktop-session.ts` stops at preflight with **562** errors. The groups:

| Missing name or error | Count |
|---|---|
| implicit `any` | 62 |
| `Worker` | 60 |
| `Transferable` | 18 |
| `OffscreenCanvas` | 12 |
| `document` | 12 |
| audio nodes | ~35 |
| `indexedDB` / `IDB*` | ~15 |
| `WebSocket` | 6 |
| compression streams | 13 |
| `bun:sqlite` | 1 |

- `desktop.ts` imports `bun:ffi` modules and `node:v8`, which scriptc's checker cannot resolve.
- Lowering blockers are unknown until type-check passes.

**Reach.** `shell/app-table.ts` imports 67 manifests, and each thunk pulls its app into the build. The heaviest error sources are apps: butler, machines, dosbox, amp, internals, beacon, archiver, executor, wine, tic80.

**Workers.**
- There are 38 `createModuleWorker` and 27 direct `new Worker` sites. Engines also spawn classic workers, a Blob-URL worker (qemu) and emscripten pthreads.
- scriptc supports `node:worker_threads` with build-time entry URLs only (`native-worker-threads.mdx`).
- `transferList` takes MessagePorts only. ArrayBuffers cannot be transferred, so they are copied or shared through `SharedArrayBuffer`.
- Workers are refused in executables with foreign-thread FFI callbacks.

**FFI.**
- `bun:ffi` is used in 10 modules, over libyore-skia, SDL3, AudioToolbox, libyore-rtc and ANGLE.
- `JSCallback` appears only in `audio/decoder.ts:31,44` (call-scoped, synchronous) and `skia/ffi.ts:1579` (accessibility frames, same thread).
- scriptc's FFI is static: a JSON manifest plus archives (`docs/ffi.mdx`).
  - Pointers are `bigint` (format 7), where Bun's are `number`.
  - Functions cannot return strings or byte arrays. Every such shim needs a length-then-`mutable-bytes` C wrapper.

**Serialization.** `desktop.ts:46,263-266,364-366` uses `node:v8` `serialize`/`deserialize` for stored records (`bun-v8-serialize-v1`). On scriptc that throws `SC2020` (`limitations/builtin-apis/v8.mdx`).

**Runtime code generation.**
- In the host:
  - `desktop.ts:1208`: runtime bundles;
  - `audio/graph-worker.ts:98,113`: AudioWorklet code in a `with` block;
  - `drawing/canvaskit-surface.ts:86`: `canvaskit.cjs`;
  - `classic-worker-scripts.ts`: `node:vm`.
- In engines: nine worker hosts use `new Function`.
- On scriptc these compile and throw `EvalError` at run time (`limitations/runtime-code-evaluation.mdx`). Coverage does not list them, so a scanner must find them.

**Dynamic imports.** 71 `import()` expressions (67 app thunks), plus about 25 computed specifiers in workers and engines. Computed `import()` is unsupported (`limitations/language-features/dynamic-imports.mdx`).

**Wasm.** (Superseded by D5: Wasmtime runs every row below, translatable or not.)
- Translatable as built (Wasm 2.0): Wren, Yoga, CanvasKit, the speech engines, file/libarchive/curl/viu, tree-sitter, ssh, tcpip, minivmac, BasiliskII, tinyemu, classicube, scummvm, tic80, projectm.
- Not translatable as built:
  - SIMD: ghostty-vt (Terminal), coreutils, v86, the pdfjs codecs, one ruffle build.
  - Shared memory: berrry-wine, greenfield, doom, qemu.
  - Exception handling: executor, busybox/sh, vim.
- Translation finds a module by the SHA-256 of the bytes handed to `WebAssembly.instantiate`. The executable reads `.wasm` files at run time from their build-time paths (`limitations/webassembly-modules.mdx`), so the bytes must come from the pack.
- `instantiateStreaming` is unsupported. Wren has no glue any more: `sdk/wren/wasm.ts` instantiates `wren.wasm` through the realm's wasm host (`sdk/platform/wasm.ts`), which a scriptc build binds to Wasmtime.

**Native libraries.**
- SDL3 and ANGLE build as dylibs only.
- Skia's and RTC's intermediates are static, but their final shims link with `-dynamiclib`.
- `angle.mm` `dlopen`s ANGLE.
- libc++ stays dynamic on macOS.

**Files.**
- About 183 `new URL(…, import.meta.url)` sites; on scriptc, `import.meta.url` is a compile-time absolute path (`limitations/module-path-globals.mdx`).
- About 130 `fetch(file:)` sites.
- Fonts, cursors, `.wap` bodies, `Bun.file`, and `bun:sqlite` profile storage.
- Measured: a `.incbin` object read through static FFI runs with its source file deleted. `comptime` cannot read files.

**scriptc support.**

| Status | APIs |
|---|---|
| Has | `fetch`, `crypto.subtle`, `structuredClone`, `node:zlib` (one-shot and streams, `builtin-apis/compression.mdx`), `child_process.fork` with a build-time worker path (`child-process-workers.mdx`), `SharedArrayBuffer` with `Atomics.wait`/`notify` |
| Lacks | `node:sqlite`, `WebSocket`, `CompressionStream`/`DecompressionStream`, `indexedDB`, `Atomics.waitAsync`, `v8.serialize` |
| Contradictory docs | `BroadcastChannel` (`globals.mdx` says no, `native-worker-threads.mdx` says yes): probe before relying on it |

## Decisions Eric owns

- **D1, before Phase 1 — the v1 native app set.** Decided 2026-11-04: v1 is every app except ScummVM, TIC-80, DOSBox, ClassiCube and the Ruffle-based hosts (`new Function` in their worker hosts, until Phase 4) and Butler (web-llm). Terminal, Wine, Machines, Executor, DOOM and Linux are in: D5 runs their wasm. The original recommendation follows.
  - Recommendation: ship v1 with apps whose engines translate and whose hosts use no runtime code generation.
  - Excluded until Phase 8:
    - Terminal (SIMD);
    - Wine, Machines, Executor, DOOM (shared memory or EH);
    - ScummVM, TIC-80, DOSBox, ClassiCube, Ruffle-based hosts (`new Function` in their worker hosts, even where their wasm translates);
    - Butler (web-llm).
  - The table is data, so the set grows without code changes.
- **D2, before Phase 8 — SIMD, threads and exception handling.** (Moot after D5.) Choose one:
  - rebuild the engines we build ourselves without them;
  - teach the fork's Wasm translator SIMD;
  - keep those apps out.

  Recommendation: rebuild first, measure each engine, and fork the translator only for an engine that is too slow without SIMD.
- **D3, before Phase 4 — AudioWorklet processors.** Today they are source strings evaluated at run time. A processor becomes a module named at build time, which changes how apps and Wren register processors.
- **D5, decided by measurement on 2026-11-04 — wasm runs on Wasmtime, not the build-time translator.** The engines' wasm is compiled at run time by Wasmtime, linked into the executable as a Rust static library (`scripts/native/scriptc/probes/wasmtime/`, pc#2259). `wasm-api.ts` stands in for the `WebAssembly` namespace over it.
  - **What it runs:** wasm supplied at run time, including SIMD, threads, shared memory with `memory.atomic.wait32`/`notify` across scriptc workers, exceptions and tags, and host calls.
  - **What it proved:** the Linux guest (vmlinux, 11,927 exports, busybox through the softmmu pass, 60 workers) boots to a shell in 3.6 s warm, against Node's 4.5–5.0 s on the same runtime commit. With an empty code cache it is 7.0 s, because Wasmtime compiles vmlinux and busybox up front.
  - **Consequences:**
    - The SIMD, shared-memory and exception-handling rows of the survey's Wasm section no longer exclude an engine.
    - D1's exclusions for Terminal, Wine, Machines, Executor and DOOM fall away. The `new Function` hosts stay excluded until Phase 4.
    - D2 is moot; Phase 8's rebuild rows 1–3, 6 and 7 are unnecessary.
    - Phase 5 links the Wasmtime shim with the other static libraries.
    - The pack carries precompiled Wasmtime code for the v1 engines, so a first launch does not compile.
  - **Cost:** the `WebAssembly` stand-in is TypeScript the program compiles, so scriptc's lowering cliffs apply to it. Two were fixed in the fork for the Linux boot (codebutler/scriptc#2, #3), and the dispatch defect (`dispatch-repro/`) is in progress.
- **D4, before Phase 9 — distribution.** Ad-hoc signing (today, `package-compiled-desktop.mjs`) or Developer ID with hardened runtime and notarization.

## Review Focus

1. **A seam bound on only one host.** Every seam task tests the unbound case: a named "unavailable" error.
2. **Teardown.** Native workers, children and sockets must end when the desktop disposes, or the process never exits (the PR #2206 timer bug class). Every worker or socket task's tests dispose and assert that the thread or process exited.
3. **Assets missing from the pack.** An unpacked path fails loudly, naming the path. The pack builder fails the build when a referenced asset is absent.
4. **Drift between the Bun and scriptc builds.** Each phase's smoke runs both builds against one scenario. Text output must be byte-equal. Pixels are checked with the agent-browser/native screenshot workflow against a reference build.
5. **Native-thread events.** Audio, camera, RTC and socket events are queued in C and drained by the poll, never delivered by a callback. Each FFI task includes a test that produces events from a native thread and asserts they arrive, in order, through the poll.

## Phases

| Phase | Deliverable | Gate to proceed |
|---|---|---|
| 0 | Pinned toolchain; coverage ratchet; capability probes | probe results recorded; they fix Task 2.1's interface and Phase 3's FFI shape |
| S | **Vertical slice:** the desktop shell and Calc from a scriptc executable (goal #2266) | the slice gate below: the desktop and Calc drawn natively, input reaching Calc, a screenshot matching the Bun build |
| 1 | A scriptc entry whose graph type-checks for the v1 set | coverage over the scriptc entry reaches lowering |
| 2 | Worker seam on `node:worker_threads` | the scriptc worker probe passes; v1 workers pass under Bun and the browser |
| 3 | Host services off Bun: FFI, serialization, SQLite, assets, sockets, process model | no `bun:` import, `Bun.` global or `node:v8` in the scriptc graph |
| 4 | No runtime code generation; emscripten glue fed from the pack | scanner finds zero `new Function`/`eval`/`node:vm`/computed `import()` in the scriptc graph |
| 5 | Static native libraries, one link | the drawing probe from Phase 0 links statically with system-only `otool -L` |
| 6 | Lowering blockers fixed until the desktop compiles | `scriptc build` succeeds; Calc renders |
| 7 | The single file | `acceptance.sh` passes |
| 8 | Engines beyond v1, one task each, per D2 | per-engine parity smoke |
| 9 | Parity, performance, CI, packaging switch | Phase 9 acceptance |

The slice runs right after Phase 0: it takes Phases 1–6 for the smallest graph that shows the desktop, so lowering blockers and FFI costs surface early. Phases 1–6 then widen the slice to the v1 set, with the slice's scenario as their regression check.

Phases 0–2 are specified task by task below. Phases 3–9 are specified to their interfaces and acceptance. Each gets its own task-level plan when its gate opens, because the data each needs (lowering blockers, per-engine rebuild results, the probes' answers) does not exist before then.

---

## Phase 0 — Toolchain, ratchet, probes

### Task 0.1: Pinned fork toolchain

**Files:**
- Create: `scripts/native/scriptc/toolchain.mjs`
- Modify: `scripts/native/scriptc/README.md` (the Reproduce section calls the script)
- Test: `scripts/native/scriptc/toolchain.test.mjs`

**Interfaces:**
- Produces `ensureScriptc({ cacheDir?: string }): Promise<{ cli: string; ref: string }>`. It builds or reuses `codebutler/scriptc` at `SCRIPTC_REF`:
  1. `pnpm install --frozen-lockfile && pnpm -r build`;
  2. the darwin runtime pack, built with Homebrew `llvm@22`;
  3. the LLVM codegen helper, from npm `@scriptc/llvm-darwin-arm64` at the fork's `packages/cli` version. This coupling breaks when the fork's helper protocol moves; the script fails the build when the versions differ.

  `cli` is an executable wrapper.
- Produces `export const SCRIPTC_REF`: the fork's `main` commit the task builds and verifies. That is `56054ee` or later; the locally verified build was the branch commit `96ea0e2`, so rebuild from the merge commit and re-run the probes before pinning.

- [ ] **Step 1: Write failing tests:**
  - `toolchain reuses a cache stamped with SCRIPTC_REF`;
  - `toolchain refuses a cache stamped with another ref`;
  - `toolchain fails when the helper version differs from the fork's cli version`.
- [ ] **Step 2: Run** `bun test scripts/native/scriptc/toolchain.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Cache under `~/Library/Caches/Yore Native/scriptc-<ref>`, with a `ref` stamp. Node ≥ 24 is required; the error names the version found.
- [ ] **Step 4: Run** the tests (PASS), then `node scripts/native/scriptc/toolchain.mjs`, then `"$cli" build scripts/native/scriptc/signals.ts -o "$tmp/s" && "$tmp/s"`. Expected: prints `42`.
- [ ] **Step 5: Commit** `feat(native): pin the scriptc fork toolchain`.

### Task 0.2: Coverage ratchet

**Files:**
- Create: `scripts/native/scriptc/coverage.mjs`
- Create: `scripts/native/scriptc/coverage-baseline.json`
- Modify: `package.json` (script `native:scriptc:coverage`)
- Test: `scripts/native/scriptc/coverage.test.mjs`

**Interfaces:**
- Consumes `ensureScriptc()` (Task 0.1).
- Produces:
  ```ts
  summarizeCoverage(diagnostics: ScriptcDiagnostics): CoverageSummary
  CoverageSummary = {
    phase: string;
    total: number;
    byCode: Record<string, number>;
    byMessage: Record<string, number>;
    byArea: Record<string, number>;
  }
  ```
  - `byArea` keys on the first three path segments.
  - The entry is an argument and defaults to `scripts/native/scriptc/desktop-session.ts` from Task 1.1. Until Task 1.1 lands, the entry is `scripts/native/desktop-session.ts`.
  - The baseline is stored **per phase** (`preflight`, `compile`, …), because counts are not comparable across phases.
  - Exit 1 when a count rises within the same phase. Advancing a phase replaces that phase's baseline.

- [ ] **Step 1: Write failing tests** over a fixture diagnostics JSON with 3 groups:
  - `summarizeCoverage groups by code, message and area`;
  - `a rise within a phase fails`;
  - `advancing to a later phase records a new baseline instead of comparing`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Message normalization: keep the quoted name in `Cannot find name`; replace other quoted spans with `'…'`.
- [ ] **Step 4: Run** `bun run native:scriptc:coverage --write-baseline`. Expected: `preflight` with about 562 (record the actual number in the commit message).
- [ ] **Step 5: Commit** `chore(native): ratchet scriptc coverage for the desktop`.

### Task 0.3: Capability probes that decide later interfaces

**Files:**
- Create: `scripts/native/scriptc/probes/` with one directory per probe (`main.ts` + expected output):
  - `worker-through-argument`;
  - `worker-shared-buffer`;
  - `fork-session`;
  - `broadcast-channel`;
  - `skia-frame-static`;
  - `wasm-from-bytes`.
- Create: `scripts/native/scriptc/probes/run.mjs`: builds each probe with `ensureScriptc().cli`, runs it under Bun and natively, and diffs the output.
- Modify: `scripts/native/scriptc/README.md` (a Results table, one row per probe)

**Interfaces:**
- Produces `runProbes(names?: string[]): Promise<ProbeResult[]>`, where `ProbeResult = { name: string; built: boolean; diagnostics: string[]; bunOutput: string; nativeOutput: string; equal: boolean }`.

**Each probe answers one question:**

| Probe | Question |
|---|---|
| `worker-through-argument` | Does `new Worker(urlParameter)` compile when the URL is a literal at the caller and passed through a function parameter? This decides Task 2.1. |
| `worker-shared-buffer` | Do `SharedArrayBuffer` with `Atomics.wait`/`notify` round-trip a 4 MiB frame between threads, and how long does it take? Measure a copy through `postMessage` too. |
| `fork-session` | Does `child_process.fork(new URL("./session.ts", import.meta.url))` re-execute the single binary, with `process.send` IPC? |
| `broadcast-channel` | Does it deliver across workers? This resolves the docs' contradiction. |
| `skia-frame-static` | Can one Skia frame in an SDL window, from a static `libyore-skia.a` + static SDL3 through a format-7 manifest, be screenshotted and compared with Bun? Pulled forward from Phase 5; its manifest becomes Phase 3's template. |
| `wasm-from-bytes` | Does the typed Wren loader (`sdk/wren/wasm.ts`) run bytes through the wasm host bound to Wasmtime, matching Bun for UTF-8, binary and suspending host calls? D5 supersedes the glue/translation experiment. This probe reads disk bytes; `.incbin` transport remains Phase 6. |

- [x] **Step 1: Write the probes and `run.mjs`.** Each probe prints a deterministic line per check. Expected outputs are written from the Bun run.
- [x] **Step 2: Run** `bun scripts/native/scriptc/probes/run.mjs`. Record every result in the README table, including failures and diagnostics verbatim. A failing probe is a result, not a blocker for this task.
- [x] **Step 3: Revise Task 2.1 if needed.** If `worker-through-argument` fails, change its interface to a per-host table keyed by worker id with a literal `new URL(…)` per entry (the `NATIVE_APP_TABLE` shape), and edit this plan before any worker migration starts.
- [x] **Step 4: Commit** `test(native): scriptc capability probes`.

---


**Measured outcome (2026-11-05):** all six runnable probes match Bun, with the
worker probe exercising the fallback forms after parameterized URLs failed
SC2020. Task 2.1 uses factories holding literal constructors. Detailed timing,
static-link and frame-parity evidence is in `scripts/native/scriptc/README.md`.

## Slice — the desktop and Calc (after Phase 0; goal #2266)

The slice applies Phases 1–6 to one small graph: the desktop shell, the toolkit, Skia through static FFI, SDL input, and Calc (a Wrench `.wap`, so the Wren VM through Wasmtime per D5). Every seam the slice does not use is bound to an unbound implementation that throws "unavailable: <seam> on scriptc".

- **S.1, the slice entry.** Create `scripts/native/scriptc/slice-session.ts` with an app table holding Calc only (the `NATIVE_APP_TABLE` shape of Task 1.1, with one row). Point the coverage ratchet (Task 0.2) at it with its own baseline file. Task 1.1 later grows this entry to the v1 set instead of writing a second one. **Status (2026-11-05): implemented**, with Calc's one-row bundled WAP table (it has no TypeScript manifest), a Bun-free session composition graph, and its own initial 190-diagnostic preflight baseline. See [slice evidence and S.2 blockers](../../../scripts/native/scriptc/slice.md). Native scriptc host bindings remain unavailable; this does not pass the later slice gate.
- **S.2, the slice's type boundary.** Task 1.2 for the slice graph only: remove the browser-global sites it reaches, annotate its implicit `any`. Gate: the slice entry's coverage leaves `preflight`. **Progress (2026-11-05):** integrated worker, media/audio, PDF, Program, optional boot-service and generated-binding boundaries retain real browser/Bun behavior and explicit unavailable slice capabilities; pinned coverage measures 50 preflight diagnostics, down from the initial 190. The runtime graph contains 1,605 modules. This integration retains main's async Wren dispatch. The gate is still open; see [slice evidence](../../../scripts/native/scriptc/slice.md).
- **S.3, the slice's workers.** Task 2.1/2.2 for the workers the slice starts (the Wren VM worker and any layout or picture worker the desktop starts at boot). Other workers stay on their old route until Phase 2 proper. **Partial boundary (2026-11-05):** Wren/painter clients use protocol-specific owned transports and browser/Bun literal factories; the shared Wren runtime takes a typed message scope. The real ownership/factory shape compiles and runs under the pinned compiler. Scriptc worker realization, layout/raster migration, and painter module loading remain open; see the [worker evidence](../../../scripts/native/scriptc/slice.md#typed-worker-boundary-partial-s2s3).
- **S.4, the slice's host services.** From Phase 3, only what the slice needs:
  - the Skia/SDL FFI as a scriptc manifest, starting from Task 0.3's `skia-frame-static`;
  - profile storage (`bun:sqlite` today; scriptc has no SQLite, so a static SQLite through FFI);
  - assets the slice reads (fonts, cursors, icons, Calc's `.wap`, the Wren wasm) from the pack;
  - `wasm-api.ts` from `scripts/native/scriptc/probes/wasmtime/` for the Wren VM, with the Wasmtime shim linked statically.
- **S.5, the slice's lowering blockers.** Phase 6 for the slice graph. Fix each in the codebutler/scriptc fork with a repro, or in pc where the code is at fault, the same way as codebutler/scriptc#2–#4.
- **Slice gate.**
  - `scriptc build` of the slice entry succeeds.
  - The executable draws the desktop and Calc. Clicks and keys reach Calc (`2+3=` shows `5`).
  - A native screenshot of that scenario compares cleanly with the Bun build's.
  - The desktop exits cleanly when its window closes.
  - Record frame time and memory against the Bun build. They are not gated yet.

## Phase 1 — A scriptc entry that type-checks

### Task 1.1: The scriptc session entry and the native app table

**Files:**
- Create: `scripts/native/scriptc/desktop-session.ts`. It builds the same session as `scripts/native/desktop-session.ts` and binds every host seam to an **unbound** implementation that throws "unavailable: <seam> on scriptc" until Phases 2–3 bind it. It imports no `bun:*` and no `node:v8`.
- Create: `shell/native-app-table.ts`
- Modify: whatever `scripts/native/desktop.ts` needs to split host binding from session construction, so both entries share the session code. Only the binding moves.
- Test: `shell/native-app-table.test.ts`, `scripts/native/scriptc/entry-graph.test.mjs`

**Interfaces:**
- Consumes the `APP_TABLE` shape from `shell/app-table.ts` (unchanged; the Bun entry keeps using it).
- Produces:
  - `export const NATIVE_APP_TABLE: typeof APP_TABLE`: the D1 set, built by importing only those manifests;
  - `export const NATIVE_EXCLUDED: Readonly<Record<string, string>>`: app id → reason;
  - `createDesktopSession(hosts: DesktopHosts): DesktopSession`, extracted from `desktop.ts`, where `DesktopHosts` lists every seam the session binds. The Bun entry passes Bun bindings; the scriptc entry passes unbound ones.

- [ ] **Step 1: Write failing tests:**
  - `every APP_TABLE id is in exactly one of NATIVE_APP_TABLE or NATIVE_EXCLUDED`;
  - `the scriptc entry's graph does not contain shell/app-table.ts, bun:*, node:v8, or sdk/system/kernel/futex.ts` (`Bun.build` metafile of the scriptc entry);
  - `the Bun entry still registers every APP_TABLE app`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Excluded-app reasons cite the survey (`"wasm uses SIMD (ghostty-vt)"`, `"new Function in vendors/scummvm-worker-host.ts"`).
- [ ] **Step 4: Run** the tests plus `bun test scripts/native/desktop.test.ts` (PASS). Then run the native package smoke (Calc, PDF, clean exit) on the Bun build: no regression. Then run `bun run native:scriptc:coverage scripts/native/scriptc/desktop-session.ts --write-baseline` and record the new preflight total.
- [ ] **Step 5: Commit** `feat(native): a scriptc session entry over the native app set`.

### Task 1.2: Host type boundary

**Files:**
- Create: `scripts/native/scriptc/tsconfig.json`, the nearest `tsconfig.json` scriptc reads (`docs/cli.mdx`). `--external-types` is coverage-only, and scriptc ignores `lib: ["dom"]` (`limitations/type-checking.mdx`).
- Create: `sdk/platform/host-types.d.ts`: opaque host types shared code genuinely names (`Transferable`). It is included through that tsconfig.
- Modify: each shared module coverage names for a browser global. Either:
  - move the browser-only implementation under `sdk/platform/renderer/dom/` or a `*-browser.ts` the browser host binds; or
  - type it through an existing seam.

  Work top-down by `byArea`.
- Test: `scripts/native/scriptc/native-graph.test.mjs`

**Interfaces:**
- Produces `browserGlobalsInGraph(entry: string): string[]`. It reads coverage's `Cannot find name '<x>'` groups for the scriptc entry and returns `file:line name`. It keys on scriptc's own diagnostics, not a text scan, so `cx.window` and `window.addCommand` are not false positives.

- [ ] **Step 1: Write the failing test** `scriptc entry graph names no unresolved browser globals`. It asserts `browserGlobalsInGraph(...)` is empty.
- [ ] **Step 2: Run it.** Expected: FAIL, listing the survey's sites.
- [ ] **Step 3: Remove the sites.** One commit per area; browser behaviour unchanged. Run each area's tests and an agent-browser smoke of an app in that area against the reference build. `WebSocket` and compression move behind Phase 3's `SocketHost` and `CompressionHost` interfaces now, with Bun and browser bindings, so the scriptc entry binds them as unbound.
- [ ] **Step 4: Annotate implicit `any`** in the scriptc graph (no `any`, no casts through `unknown` for host values). Run `bun run typecheck`, then the coverage ratchet. Expected: phase advances past `preflight`, and the `compile` baseline is recorded.
- [ ] **Step 5: Commit** per area; final commit `chore(native): the scriptc entry type-checks`.

---

## Phase 2 — One worker seam, two hosts

### Task 2.1: Typed `HostWorker` contract

Task 0.3 rejects `new Worker(urlParameter)` and `new Worker(URL_TABLE[id])`
with SC2020. Use a per-host factory table whose entries each contain a literal
`new Worker(new URL("./worker.ts", import.meta.url))`. Literal URLs, constant URL
aliases, factory tables and switches passed; passing URLs through parameters did not.

**Files:**
- Modify: `sdk/platform/worker-host.ts`. Fold in `sdk/platform/make-worker.ts` and delete it.
- Modify: the 38 `createModuleWorker` callers and the direct `new Worker` sites reachable from either native entry. Excluded engines keep theirs until Phase 8.
- Create: `sdk/platform/worker-scope.ts`
- Test: `sdk/platform/worker-host.test.ts`, `sdk/platform/worker-scope.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface HostWorker<Out, In> {
    postMessage(message: Out, transfer?: readonly ArrayBuffer[]): void; // transfer is a hint: a host that cannot transfer copies
    onMessage(fn: (message: In) => void): () => void;
    onError(fn: (error: Error) => void): () => void;
    onExit(fn: () => void): () => void; // fires when the thread ends, terminated or not
    terminate(): Promise<void>;         // settles after the thread has exited
  }
  // WorkerId is the closed union of registered worker ids. A protocol map
  // binds each id to its Out/In pair; callers cannot choose arbitrary types.
  export interface WorkerHost {
    createModuleWorker<Id extends WorkerId>(id: Id): HostWorker<WorkerOut<Id>, WorkerIn<Id>>;
  }
  export interface OwnedWorker<Out, In> { readonly worker: HostWorker<Out, In>; readonly signal: AbortSignal; dispose(): Promise<void> }
  // sdk/platform/worker-scope.ts — imported by each worker module; picks its binding at module load
  export function workerScope<In, Out>(): {
    postMessage(message: Out, transfer?: readonly ArrayBuffer[]): void;
    onMessage(fn: (message: In) => void): () => void;
    close(): void;
  }
  ```
  - Each worker protocol defines its `Out`/`In` message unions next to its client, typed, never `unknown`. The registry maps stable ids to those pairs.
  - Each host has a table of zero-argument factories keyed by that registry, with a literal worker constructor inside each factory. Clients pass the id, not a URL; the shared wrapper receives an already-created worker. Keep the constructor at the literal site so scriptc discovers the child graph. Test that each id selects the correct factory and protocol.
  - `workerHost()` and `bindWorkerHost()` keep their names. `createModuleWorker()` and `bindModuleWorkerFactory()` are removed.
  - Bindings: the browser's over `Worker`, Bun's over Bun's `Worker` (its `close` event drives `onExit`).
  - `workerScope` binds `self` on the browser and Bun, and `parentPort` on scriptc.

- [ ] **Step 1: Write failing tests** against a fake `WorkerHost`:
  - `dispose settles after the host reports exit`;
  - `a worker that exits by itself settles dispose and aborts signal`;
  - `onMessage unsubscribe stops delivery`;
  - `unbound host throws "Desktop workers are not bound"`;
  - `terminate twice settles once`;
  - `workerScope delivers and posts through the bound scope`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement and migrate.** `w.onmessage = e => f(e.data)` becomes `w.onMessage(f)`, and a worker's `self.onmessage` becomes `workerScope().onMessage`. Name each protocol's `Out`/`In` types where the client already has message shapes.
- [ ] **Step 4: Run** `bun test sdk/platform sdk/gui sdk/system sdk/wren` and `bun run typecheck`. Then run agent-browser smokes **(browser build)** against the reference build: Help search (editor tasks), Wrench Run (Wren VM worker), Filer zip, Speech. Then the native package smoke **(Bun build)**: Calc, PDF, clean exit.
- [ ] **Step 5: Commit** `refactor(platform): a typed HostWorker contract for every desktop worker`.

### Task 2.2: scriptc host on `node:worker_threads`

**Files:**
- Create: `sdk/platform/native/scriptc/worker-host.ts`
- Modify: `sdk/platform/worker-scope.ts` (add the `parentPort` binding, chosen when `node:worker_threads`' `isMainThread` is false and no `self` exists)
- Modify: `scripts/native/scriptc/desktop-session.ts` (bind it)
- Test: `sdk/platform/native/scriptc/worker-host.test.ts`; a probe at `scripts/native/scriptc/probes/desktop-workers/` that spawns each v1 worker module and round-trips one request

**Interfaces:**
- Consumes `HostWorker`, `WorkerHost` and `workerScope` (Task 2.1), and `worker-shared-buffer`'s measured result (Task 0.3).
- Produces `scriptcWorkerHost: WorkerHost` over `node:worker_threads`. `transfer` copies (scriptc refuses ArrayBuffer transfer, `native-worker-threads.mdx`). Display-paced frames and audio use `SharedArrayBuffer` regions the protocol already defines, wherever the probe measured copying a frame as more than 1 ms.

- [ ] **Step 1: Write failing tests (Bun, over `node:worker_threads`):**
  - `round-trips a typed message`;
  - `a transfer list is copied, and the sender keeps its buffer`;
  - `dispose exits the thread and a child process exits within 2 s`;
  - `the scriptc graph has no computed worker URLs` (scanner over the scriptc entry).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Convert any v1 protocol whose per-frame copy the probe measured over 1 ms to a `SharedArrayBuffer` region; list the converted protocols in the commit message.
- [ ] **Step 4: Run** the tests (PASS). Build the `desktop-workers` probe with the pinned scriptc and diff it against Bun. Expected: identical output, and the process exits.
- [ ] **Step 5: Commit** `feat(native): node:worker_threads worker host for scriptc builds`.

**Phase 2 gate:** the `desktop-workers` probe passes natively, and every v1 worker passes under Bun and the browser. The whole desktop's workers run under scriptc only in Phase 6.

---

## Phase 3 — Host services off Bun (interfaces and acceptance)

**FFI: one symbol table, two bindings.**
- `scripts/native/ffi/symbols.ts` declares every native symbol once: name, C signature, library, and callback kind (call-scoped or retained).
- A generator emits two outputs:
  - the Bun `dlopen` tables the ten `bun:ffi` modules use today;
  - a scriptc `ffi.json` (format 7; spans from format 6; retained callbacks from format 4, each with its release binding; no format 5).
- A C wrapper layer (`sdk/platform/native/ffi-wrappers/*.c`) gives every string- or bytes-returning symbol a `size` call plus a `copy into mutable-bytes` call. Pointers are `bigint` in the scriptc binding.
- Callback changes:
  - The decoder's `JSCallback`s become format 2/3 call-scoped callbacks.
  - The accessibility frame callback becomes a format-4 retained callback with a release binding in the shim.
- **Acceptance:**
  - the generated Bun tables equal today's (snapshot test);
  - `bun:ffi` appears only in the generated Bun binding module;
  - the Phase 0 `skia-frame-static` probe runs on the generated manifest.

**Serialization.**
- `desktop.ts`'s `node:v8` record encoding moves behind `RecordCodec { encode(value: StoredValue): Uint8Array; decode(bytes: Uint8Array): StoredValue }`.
- The new encoding (`yore-record-v2`: canonical JSON plus typed-array and binary tagging) is written by both hosts.
- `bun-v8-serialize-v1` records are read by the Bun host and migrated on first open. The scriptc host refuses an unmigrated profile with a message to open it once in the Bun build. (Phase 9 decides whether to keep that refusal.)
- **Acceptance:** round-trip tests for every stored value kind, and a migration test over a v1 fixture profile.

**SQLite.**
- `native-sqlite-user-fs.ts`, `sqlite-owner.ts`, `record-store.ts` and `ndk-cache.ts` move behind `SqliteHost { open(path: string): SqliteDb }`. `SqliteDb` is the subset of `exec`, `prepare(sql) → { run, get, all }` and `transaction(fn)` that those four call; the subset is enumerated from their call sites in the task plan.
- Bindings:
  - Bun: `bun:sqlite`.
  - scriptc: the SQLite amalgamation as a static archive (`vendor/sqlite/build.sh`, pinned version, `SQLITE_THREADSAFE=1`, `SQLITE_TEMP_STORE=3` so it never writes outside the profile).
- **Acceptance:** the user-fs suite passes on both bindings, and the same operation script produces identical query results on both.

**Assets.**
- Interface: `AssetHost { read(path: string): Uint8Array; has(path: string): boolean }`.
- Bindings:
  - Bun: the checkout or the `Resources` tree (today's `checkoutAssets`). Bun and the browser also expose `url(path)`; scriptc has no file or custom-scheme `fetch`, so callers needing a URL keep it on those hosts.
  - scriptc: a linked pack. `scripts/native/assets/pack.mjs` writes `assets.bin`, a sorted index, and an `.s` file `.incbin`-ing both; reads go through format-6 spans.
- What the pack carries: fonts, cursors, icons, `.wap` bodies, speech voices, and **every `.wasm`'s bytes**.
- The ~130 `fetch(file:)` and ~183 resource `new URL(…, import.meta.url)` sites in the scriptc graph read through `AssetHost`. Worker and `fork` entry URLs stay literal `new URL(…, import.meta.url)`, because scriptc resolves those at build time.
- **Acceptance:**
  - the pack builder fails on a missing referenced asset;
  - a test lists every asset reference in the scriptc graph and asserts each is packed;
  - `read` of an unknown path throws, naming it.

**Sockets and compression.**
- `SocketHost.webSocket(url)` keeps the browser `WebSocket` shape. The scriptc binding uses libdatachannel's `rtc::WebSocket` (already in libyore-rtc's static set); events are queued in C and polled.
- `CompressionHost` binds over `node:zlib` on scriptc and the stream APIs elsewhere.
- **Acceptance:** YoreNet connects in a scriptc build (no `mocknet`), and Nostr fetches a note.

**Process model.** `session-supervisor.ts`'s `Bun.spawn` relaunch becomes `child_process.fork(new URL("./desktop-session.ts", import.meta.url))` with `process.send` IPC, as the `fork-session` probe established. If that probe failed, the fallback is one process with an in-process session restart.

**Gate:** no `bun:` import, `Bun.` global or `node:v8` in the scriptc graph (scanner test).

## Phase 4 — No runtime code generation (interfaces and acceptance)

**Runtime bundles** (`desktop.ts:1208`, `graph-worker.ts:113`) become static imports in a generated `runtime-bundles.ts`, keyed by bundle id, covering what the v1 set loads.

**Emscripten glue.** Each glue in the v1 graph (Wren, Yoga, CanvasKit, the speech engines, file, libarchive, curl, tree-sitter, ssh) is instantiated through `Module.instantiateWasm`, with bytes from `AssetHost`. It never reaches its `instantiateStreaming`, `fetch` or `fs` branch. A test per glue fails if those branches run.

**CanvasKit.**
- `canvaskit-surface.ts:86` evaluates `canvaskit.cjs`. Either re-vendor an ESM build through `vendor/canvaskit/build-source.sh` and import it statically, or keep the CommonJS build and import it statically.
- The task plan decides, after checking which form scriptc lowers.
- Its 7.0 MB wasm runs on Wasmtime (D5); its bytes come from the pack.

**AudioWorklet processors (D3).**
- A processor is a module exporting a class; the graph worker imports processors from a generated registry.
- App- and Wren-supplied processor source is no longer evaluated. Wren gets the fixed processor vocabulary D3 decides.

**Classic scripts.** `node:vm` classic scripts are used only by excluded engines and stay excluded until Phase 8.

**Gate:** a scanner over the scriptc graph finds zero `new Function`, `eval`, `node:vm` or computed `import()`. On scriptc these compile and throw at run time, so coverage cannot be the gate.

## Phase 5 — Static native libraries (interfaces and acceptance)

**Static builds.**
- SDL3 builds with `-DSDL_SHARED=OFF -DSDL_STATIC=ON`: `build-macos-sdl3.mjs --static`.
- ANGLE builds its static `libEGL_static`/`libGLESv2_static` targets. In `angle.mm`, the `dlopen` becomes direct linkage behind a compile flag; the Bun build keeps `dlopen`.

**Skia and RTC shims** are archived (`libyore-skia.a`, `libyore-rtc.a`) instead of linked with `-dynamiclib`. The generated `ffi.json` lists the archives and frameworks (Metal, PDFKit, AVFoundation, Vision, …).

**Acceptance:** the `skia-frame-static` probe, now on the generated manifest and all four static libraries:
- `otool -L` lists `/usr/lib` libraries and system frameworks only;
- its frame matches the Bun build's screenshot.

## Phase 6 — Lowering blockers to a compiling desktop

The survey cannot see past preflight. This phase is iterative:

1. Run the coverage ratchet on the scriptc entry.
2. Take the largest group and classify it:
   - **scriptc bug:** fork PR with a corpus program, then bump `SCRIPTC_REF`;
   - **unsupported but replaceable pattern in Yore:** fix it in Yore with a test;
   - **design limit:** decision for Eric.
3. Repeat. The fork is rebased onto upstream once per iteration, not continuously.

The `compile` phase count may only fall.

The task plan for this phase is written from the first lowering report, once Phase 4's gate opens. It must also cover:
- **Pump fidelity:** `setInterval`/`setTimeout` resolution and event-loop interleaving of the `ys_host_poll` pump under scriptc vs Bun, measured with the frame-clock watch.
- **A development build mode:** `--optimization=dev`, a `.dSYM`, and an optional `--sanitize` lane (`limitations/native-debugging.mdx`).

**Acceptance:** `scriptc build scripts/native/scriptc/desktop-session.ts` succeeds; the binary opens Calc; its screenshot matches the Bun build's apart from the clock.

## Phase 7 — The single file

**Writes** go only to the profile directory (`~/Library/Application Support/Yore`).

**Paths:**
- `import.meta.url` bakes the build path into the binary. Build in CI from a fixed canonical path, and strip symbols.
- A path that would expose a developer's home directory fails the acceptance.

**Acceptance (scripted as `scripts/native/scriptc/acceptance.sh`):**
1. Copy the binary alone into an empty directory.
2. Run under `sandbox-exec`, denying writes outside the profile and reads of the checkout and old caches.
3. Run the package smoke:
   - Calc;
   - PDF;
   - an audio tone;
   - YoreNet connect;
   - Wrench Form App with a locked Toolbox tool;
   - 20 resizes;
   - clean exit within 5 s of the window closing.
4. Check that `otool -L` shows only `/usr/lib` libraries and frameworks.
5. Check that `strings` shows no path under `/Users/`.

## Phase 8 — Engines beyond v1 (one task per engine, per D2)

D5 makes the rebuild and translator rows (1–3, 6, 7) unnecessary: those engines run on Wasmtime as built. What remains is row 4's `new Function`/`importScripts` removal, and each engine's parity smoke on Wasmtime.

| Order | Engine | Work |
|---|---|---|
| 1 | Terminal (ghostty-vt) | rebuild without SIMD |
| 2 | busybox/sh/vim | rebuild with `-sSUPPORT_LONGJMP=emscripten`, no wasm-EH |
| 3 | coreutils | rebuild without SIMD |
| 4 | ScummVM, TIC-80, DOSBox, ClassiCube | their wasm already translates; replace their hosts' `new Function`/`importScripts` with static imports |
| 5 | DOOM | single-threaded rebuild |
| 6 | Executor | rebuild in its fork without `-pthread -fwasm-exceptions` |
| 7 | QEMU, Wine | need shared memory: fork scriptc's translator or stay excluded (decision) |

Each task:
- rebuilds in the engine's own fork where one exists (vendoring rules);
- makes worker URLs literal;
- passes a parity smoke against the Bun build;
- measures throughput against the SIMD/threaded build and reports it;
- moves the app from `NATIVE_EXCLUDED` to `NATIVE_APP_TABLE`.

## Phase 9 — Parity, performance, CI, switch

- **Parity matrix:** every app in `NATIVE_APP_TABLE`, opened in both builds and screenshot-compared.
- **Performance:**
  - measure cold start, first Calc frame, a 60 s resize-and-scroll trace, and peak memory, for scriptc vs Bun;
  - run the frame-clock watch (`.claude/rules/freeze-diagnosis.md`) on both;
  - a regression over 10% blocks the switch.
- **CI:** a `scriptc-native` job on the self-hosted macOS runner. It builds the toolchain (cached by `SCRIPTC_REF`), runs the coverage ratchet, builds the binary, and runs `acceptance.sh`.
- **Packaging:** `bun run native:package --scriptc` produces `Yore.app` with the scriptc binary as `Contents/MacOS/Yore`, and no `Resources/runtime` or `Resources/native`. Signing follows D4. The Bun package remains until Eric switches the default.
- **Acceptance:** everything above green on two consecutive runs; Eric switches the default.

## Risks

- **Lowering blockers are unmeasured** (Phase 6), and the fork may grow. Mitigations: the per-phase ratchet, and a decision gate whenever a group needs a scriptc design change rather than a fix.
- **Untyped vendored glue** (emscripten output, `canvaskit.cjs`) compiles in scriptc's dynamic tier (`docs/coverage.mdx`, SC6101). It is slower than typed code and may hit dynamic-tier limits. Phase 6 measures it.
- **Wasmtime wasm and scriptc code vs JavaScriptCore:** performance is unknown. It is measured per engine in Phase 8 and overall in Phase 9.
- **scriptc moves fast** (585 commits per release). The fork rebases per Phase 6 iteration.
- **Shared memory for frames and audio** replaces transfers on scriptc. Synchronization bugs there show up as tearing or audio glitches; Review Focus 5 and the probe's measurements cover them.
- **`Atomics.waitAsync` is unsupported.** Its users (`sdk/system/kernel/futex.ts` and excluded engines) must stay out of the scriptc graph; the Task 1.1 graph test asserts it.
