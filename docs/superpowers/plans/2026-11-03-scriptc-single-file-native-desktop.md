# Single-file native desktop on scriptc — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the native macOS desktop as ONE executable, compiled ahead of time by scriptc, that runs from any directory with every filesystem write denied: no Bun, no adjacent libraries or resources, no extraction.

**Architecture:** Keep the toolkit, shell and services. Replace each Bun-only or browser-only mechanism with a host seam the native host binds (workers, FFI, storage, assets, sockets), so the graph scriptc compiles names only APIs it lowers. Native libraries become static archives linked into the executable; assets become a linked data object read through static FFI; wasm engines are translated by scriptc at build time.

**Tech Stack:** TypeScript; scriptc from Yore's fork `codebutler/scriptc` (≥ `56054ee`); LLVM 22; Skia, SDL3, ANGLE, libdatachannel, SQLite as static archives; Bun stays the dev runtime and the reference build.

**Spec:** this document. Evidence it argues from:
- `scripts/native/scriptc/README.md` (probe results);
- the 2026-11-03 survey summarized under "Survey";
- PR #2213 (reactive engine port).

## Global Constraints

- **The fork rule.** scriptc changes go to `codebutler/scriptc` as PRs within the fork. Each lands with a corpus program that fails before and matches Node byte for byte after. Never contact `vercel-labs/scriptc`.
- **No app-specific hacks** in shared layers (CLAUDE.md). A seam never branches on an app id.
- **Honest gaps.** An engine or app that cannot ship in the single file is left out of the native app table with a reason. It is never stubbed to look working.
- **One API, two hosts.** Every seam has a Bun implementation and a scriptc implementation. The Bun build stays the default until Phase 9's gate passes.
- **Acceptance is measured,** never inferred from a compiler flag:
  - `otool -L` lists only `/usr/lib/libSystem.B.dylib` and system frameworks;
  - the binary runs from an otherwise empty directory under `sandbox-exec` denying all writes.
- Every phase ends with lint, format, typecheck and targeted tests green. Phases that change rendering also need an agent-browser and native smoke compared against `main`.

## Survey (2026-11-03): what stands between the desktop and scriptc

- **Type-check:** `scriptc coverage scripts/native/desktop-session.ts` stops at preflight with **562** errors. The largest groups:
  - implicit `any`: 62
  - `Worker`: 60
  - `Transferable`: 18
  - `OffscreenCanvas`: 12
  - `document`: 12
  - audio nodes: ~35
  - `indexedDB` / `IDB*`: ~15
  - `WebSocket`: 6
  - compression streams: 13
  - `bun:sqlite`: 1

  Lowering blockers are unknown until type-check passes.
- **Reach:** `shell/app-table.ts` imports 67 manifests, and each thunk pulls an app into the build. The heaviest error sources are apps: butler, machines, dosbox, amp, internals, beacon, archiver, executor, wine, tic80.
- **Workers:**
  - 38 `createModuleWorker` and 27 direct `new Worker` sites.
  - Engines also spawn classic workers, a Blob-URL worker (qemu) and emscripten pthreads.
  - scriptc supports `node:worker_threads` with build-time entry URLs, and nothing else.
- **FFI:**
  - `bun:ffi` in 10 modules, over libyore-skia, SDL3, AudioToolbox (with `JSCallback`), libyore-rtc and ANGLE.
  - scriptc FFI is static: a JSON manifest plus archives. Format 5 delivers callbacks from foreign threads on the event loop; format 6 adds writable spans.
- **Runtime code generation:**
  - In the host: `desktop.ts:1208` runtime bundles; `audio/graph-worker.ts:98,113` (AudioWorklet in a `with` block); `drawing/canvaskit-surface.ts:86` (`canvaskit.cjs`); `classic-worker-scripts.ts` (`node:vm`).
  - In engines: nine worker hosts use `new Function`.
- **Dynamic imports:** 71 `import()` expressions (67 app thunks), plus about 25 computed specifiers in workers and engines.
- **Wasm:**
  - Translatable (Wasm 2.0): Wren, Yoga, CanvasKit, the speech engines, file/libarchive/curl/viu, tree-sitter, ssh, tcpip, minivmac, BasiliskII, tinyemu, classicube, scummvm, tic80, projectm.
  - Not as built:
    - SIMD: ghostty-vt (Terminal), coreutils, v86, pdfjs codecs, one ruffle build.
    - Shared memory: wine-assembly, greenfield, doom, qemu.
    - Exception handling: executor, busybox/sh, vim.
- **Native libraries:**
  - SDL3 and ANGLE build as dylibs only.
  - Skia's and RTC's intermediates are static, but their final shims are linked `-dynamiclib`.
  - `angle.mm` `dlopen`s ANGLE.
- **Files:**
  - About 183 `new URL(…, import.meta.url)` sites and about 130 `fetch(file:)` sites.
  - Fonts, cursors, `.wap` bodies, `Bun.file` and `bun:sqlite` profile storage.
  - Measured: a `.incbin` object read through static FFI runs with the source file deleted. `comptime` cannot read files.
- **scriptc has no** `node:sqlite`, `WebSocket`, `CompressionStream`/`DecompressionStream`, `indexedDB` or `structuredClone`. It does have `fetch`, `crypto.subtle`, `TextDecoder` (partial) and `BroadcastChannel`.

## Decisions Eric owns (each blocks the phase noted)

- **D1, before Phase 1 — the v1 native app set.** Recommendation: ship v1 with the apps whose engines translate; leave out Terminal (SIMD), Wine, Machines, Executor, DOOM, ScummVM-class hosts, Butler and anything else using runtime code generation until Phase 8 brings them in one by one. The native app table is data (Task 1.1), so the set can grow without code changes.
- **D2, before Phase 8 — SIMD and threads.** Choose one:
  - rebuild our own wasm engines without SIMD/pthreads/wasm-EH (ghostty-vt, coreutils, busybox/sh/vim are ours to build);
  - teach scriptc's Wasm translator SIMD (a large fork feature);
  - keep those apps out of the single file.

  Recommendation: rebuild first, measure each engine's speed, and fork scriptc only for an engine that cannot run without SIMD.
- **D3, before Phase 4 — AudioWorklet processors.** Today they are code strings evaluated at run time. A processor must become a module named at build time, which changes how apps and Wren register processors.

## Review Focus

1. **A seam bound on only one host.** An unbound host must throw a named "unavailable" error and never fall back to a browser global (renderer-boundary rule 3). Every seam task's tests cover the unbound case.
2. **Worker teardown.** Native workers must exit when the desktop disposes, or the process never exits (the YoreNet timer bug class, PR #2206). Every worker task's tests dispose and assert the thread exited.
3. **Assets missing from the pack.** A lookup of an unpacked path must fail loudly, naming the path. The pack builder fails the build when a statically referenced asset is absent.
4. **Behavioural drift between the Bun and scriptc builds.** Every phase's smoke runs both builds against the same scenario and diffs outputs. Byte equality where the output is text; the agent-browser/native screenshot workflow where it is pixels.
5. **Callbacks from native threads.** Audio, camera and RTC call back from their own threads. They must use FFI format 5 delivery, never a direct call into the scriptc heap. Each FFI binding task has a test that fires a callback from a native thread.

## Phases

| Phase | Deliverable | Gate to proceed |
|---|---|---|
| 0 | Reproducible scriptc toolchain + tracked coverage baseline | `bun run native:scriptc:coverage` prints the 562 baseline |
| 1 | Native graph type-checks: native app table, host type boundary | coverage reaches lowering for the v1 app set |
| 2 | Worker seam on `node:worker_threads` | all v1 workers run under both builds; teardown exits |
| 3 | Host services off Bun: FFI manifests, SQLite, asset pack, sockets | no `bun:*` import in the v1 graph |
| 4 | No runtime code generation in the v1 graph | coverage reports zero SC1090 eval/`Function` sites |
| 5 | Static native libraries, one link | `otool -L` shows only system libraries |
| 6 | Lowering blockers fixed (fork or Yore) to a compiling desktop | `scriptc build` succeeds; Calc renders |
| 7 | Embedded assets complete; no file reads outside the profile | sandboxed no-write, empty-directory run passes the smoke |
| 8 | Engines beyond v1, one per task, per D2 | per-engine parity smoke |
| 9 | Parity, performance, CI, packaging switch | Phase 9 acceptance below |

Phases 0–2 are specified task by task below. Phases 3–9 are specified to their interfaces and acceptance. Each one gets its own task-level plan, written when its gate opens: the survey data each needs (lowering blockers, per-engine rebuild results) does not exist until the phase before it lands.

---

## Phase 0 — Toolchain and baseline

### Task 0.1: Pinned fork toolchain script

**Files:**
- Create: `scripts/native/scriptc/toolchain.mjs`
- Modify: `scripts/native/scriptc/README.md` (Reproduce section points at the script)
- Test: `scripts/native/scriptc/toolchain.test.mjs`

**Interfaces:**
- Produces: `ensureScriptc({ cacheDir?: string }): Promise<{ cli: string; ref: string }>` builds or reuses `codebutler/scriptc` at the pinned `SCRIPTC_REF`:
  1. `pnpm install --frozen-lockfile && pnpm -r build`;
  2. builds the darwin runtime pack with Homebrew `llvm@22`;
  3. installs the LLVM codegen helper from `@scriptc/llvm-darwin-arm64@0.4.7`.

  `cli` is an executable wrapper path.
- Produces: `export const SCRIPTC_REF = "56054eeaac319b016070a4c25fee8fcaf0c875dc"`.

- [ ] **Step 1: Write failing tests:**
  - `toolchain resolves a cached build at SCRIPTC_REF without rebuilding` (fake cache dir containing a `ref` stamp);
  - `toolchain refuses a cache stamped with another ref`.
- [ ] **Step 2: Run** `bun test scripts/native/scriptc/toolchain.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `ensureScriptc`. Default cache `~/Library/Caches/Yore Native/scriptc-<ref>`; stamp file `ref`; Node ≥ 24 is required (error names the version).
- [ ] **Step 4: Run the tests (PASS). Then run `node scripts/native/scriptc/toolchain.mjs` and `"$cli" --version`.** Expected: prints `0.4.7`.
- [ ] **Step 5: Commit** `feat(native): pin the scriptc fork toolchain`.

### Task 0.2: Coverage baseline tracker

**Files:**
- Create: `scripts/native/scriptc/coverage.mjs`
- Create: `scripts/native/scriptc/coverage-baseline.json`
- Modify: `package.json` (script `native:scriptc:coverage`)
- Test: `scripts/native/scriptc/coverage.test.mjs`

**Interfaces:**
- Consumes: `ensureScriptc()` (Task 0.1).
- Produces: `summarizeCoverage(diagnostics: ScriptcDiagnostics): CoverageSummary` where `CoverageSummary = { phase: string; total: number; byCode: Record<string, number>; byMessage: Record<string, number>; byArea: Record<string, number> }`. `byArea` keys on the first three path segments. The CLI writes the summary for `scripts/native/desktop-session.ts` and diffs it against the baseline. Exit 1 when any count rises, 0 otherwise. It prints the delta.

- [ ] **Step 1: Write failing tests** over a fixture diagnostics JSON with 3 groups:
  - `summarizeCoverage groups counts by code, message and area`;
  - `compare fails when a count rises and passes when it falls`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Message normalization matches the survey: quoted names kept for `Cannot find name`, other quoted spans replaced with `'…'`.
- [ ] **Step 4: Run** `bun run native:scriptc:coverage --write-baseline`. Expected: baseline total 562 (± changes merged since 2026-11-03; record the actual number in the commit message).
- [ ] **Step 5: Commit** `chore(native): track scriptc coverage for the desktop`.

---

## Phase 1 — The native graph type-checks

### Task 1.1: Native app table as data

**Files:**
- Create: `shell/native-app-table.ts`
- Modify: `scripts/native/desktop.ts` (the native session registers `NATIVE_APP_TABLE`, not `APP_TABLE`)
- Test: `shell/native-app-table.test.ts`

**Interfaces:**
- Consumes: `APP_TABLE` from `shell/app-table.ts` (its shape stays unchanged).
- Produces: `export const NATIVE_APP_TABLE: typeof APP_TABLE` contains the D1 set. It is built by importing only those manifests, never by filtering `APP_TABLE`: a filter would keep every other app's thunk in scriptc's graph. It is accompanied by `export const NATIVE_EXCLUDED: Record<string, string>` (app id → one-line reason) for each excluded app.

- [ ] **Step 1: Write failing tests:**
  - `every APP_TABLE id is either in NATIVE_APP_TABLE or NATIVE_EXCLUDED, never both`;
  - `native-app-table.ts does not import shell/app-table.ts at runtime` (read the source; only `import type` is allowed).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** with the D1 set; reasons cite the survey (`"wasm uses SIMD (ghostty-vt)"`, `"runtime code generation (new Function in vendors/dosbox-worker-host.ts)"`).
- [ ] **Step 4: Run the tests and the existing native tests:** `bun test shell/native-app-table.test.ts scripts/native/desktop.test.ts` → PASS. Then run `bun run native:scriptc:coverage` and record the drop.
- [ ] **Step 5: Commit** `feat(native): choose the native app set as data`.

### Task 1.2: Host type boundary for the native graph

**Files:**
- Create: `sdk/platform/host-types.d.ts`. It declares opaque host types that shared code genuinely names: `Transferable`, and the `Worker` facade until Task 2.1 retires it.
- Modify: each shared (`sdk/gui`, `sdk/system`, `sdk/lib`) module the baseline names for a browser global. Either move the browser-only code under `sdk/platform/renderer/dom/` or a `*-browser.ts` file the browser host binds, or type it through an existing host seam. The coverage report gives the list; work it top-down by `byArea`.
- Test: `scripts/native/scriptc/native-graph.test.mjs`

**Interfaces:**
- Produces: `assertNativeGraphHasNoBrowserGlobals(files: string[]): string[]` scans the native session's import graph (from `Bun.build` metafile) and returns `file:line name` for each use of `document`, `window`, `indexedDB`, `AudioContext`, `OffscreenCanvas`, `HTMLElement`, `navigator`, `location`, `requestAnimationFrame`, `WebSocket`, `CompressionStream`, `DecompressionStream`.

- [ ] **Step 1: Write the failing test** `native session graph names no browser globals`. It asserts an empty list; it currently lists the survey's sites.
- [ ] **Step 2: Run it.** Expected: FAIL with the site list.
- [ ] **Step 3: Remove sites until the list is empty.** Group commits by area (`sdk/system/files`, `sdk/lib/linux`, `sdk/system/nostr`, …). Each commit moves one browser-only implementation behind its host binding with no behaviour change on the browser. Run that area's existing tests per commit. `WebSocket` and compression move behind Phase 3's seams; until those land, the module is reached only from excluded apps, or its Bun implementation is bound by `desktop.ts`.
- [ ] **Step 4: Run** the test (PASS), `bun run typecheck`, and `bun run native:scriptc:coverage`. Expected: no `Cannot find name` groups; the remaining implicit-`any` groups are the next step.
- [ ] **Step 5: Fix implicit `any`** in the remaining native-graph files (annotate, no `any`). Then re-run coverage. Expected: `phase` advances past `preflight` for the D1 set.
- [ ] **Step 6: Commit** per area as above; final commit `chore(native): the native graph type-checks under scriptc`.

---

## Phase 2 — One worker seam, two hosts

### Task 2.1: `HostWorker` contract replaces the DOM `Worker` type

**Files:**
- Modify: `sdk/platform/worker-host.ts`, `sdk/platform/make-worker.ts` (fold into `worker-host.ts`; delete `make-worker.ts`)
- Modify: the 38 `createModuleWorker` callers and the in-scope direct `new Worker` sites (v1 set only; excluded engines keep theirs until Phase 8)
- Test: `sdk/platform/worker-host.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface HostWorker {
    postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void;
    onMessage(fn: (data: unknown) => void): () => void;
    onError(fn: (error: Error) => void): () => void;
    terminate(): Promise<void>; // settles after the thread has exited
  }
  export interface WorkerHost { createModuleWorker(url: URL): HostWorker }
  export interface OwnedWorker { readonly worker: HostWorker; readonly signal: AbortSignal; dispose(): Promise<void> }
  ```
  `workerHost()` and `bindWorkerHost()` keep their names. `createModuleWorker` and `bindModuleWorkerFactory` are removed. The browser host binds a `HostWorker` over `Worker`; the Bun native host binds one over Bun's `Worker`.

- [ ] **Step 1: Write failing tests:**
  - `owned worker dispose settles after the host reports thread exit`;
  - `onMessage unsubscribe stops delivery`;
  - `unbound host throws "Desktop workers are not bound"`;
  - `terminate called twice settles once`.

  All run against a fake `WorkerHost` recording calls.
- [ ] **Step 2: Run them.** Expected: FAIL on the new type.
- [ ] **Step 3: Implement the contract; migrate callers** (mechanical: `w.onmessage = e => f(e.data)` becomes `w.onMessage(f)`).
- [ ] **Step 4: Run** `bun test sdk/platform sdk/gui sdk/system sdk/wren`, `bun run typecheck` and agent-browser smokes. The smokes cover:
  - Help search (editor tasks);
  - Wrench Run (Wren VM worker);
  - Filer zip;
  - Speech.

  All match `main`.
- [ ] **Step 5: Commit** `refactor(platform): one HostWorker contract for every desktop worker`.

### Task 2.2: scriptc host on `node:worker_threads`

**Files:**
- Create: `sdk/platform/native/scriptc/worker-host.ts`
- Create: `sdk/platform/native/scriptc/worker-entry.ts` (the worker-side adapter: `parentPort` → the `self`-shaped `onmessage`/`postMessage` the worker modules use)
- Modify: each v1 worker module's entry to import its scope from a `workerScope()` seam instead of using `self` (same contract on both hosts)
- Test: `sdk/platform/native/scriptc/worker-host.test.ts`; a scriptc corpus-style probe at `scripts/native/scriptc/worker.ts`

**Interfaces:**
- Consumes: `HostWorker`, `WorkerHost` (Task 2.1).
- Produces:
  - `scriptcWorkerHost: WorkerHost` builds on `new Worker(url, { workerData })` from `node:worker_threads`;
  - `workerScope(): { postMessage(m, transfer?): void; onMessage(fn): () => void; close(): void }` is exported from `sdk/platform/worker-scope.ts`, with the browser/Bun binding over `self` and the scriptc binding over `parentPort`.

  Entry URLs must be literal `new URL("./x.ts", import.meta.url)` at each spawn site. The test asserts no computed worker URL remains in the v1 graph.

- [ ] **Step 1: Write failing tests:**
  - `node worker round-trips a message and an ArrayBuffer transfer`;
  - `dispose exits the thread and the process can exit` (a child process must exit within 2 s);
  - `v1 graph has no computed worker URLs`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Transfer lists carry only `ArrayBuffer`s (scriptc clones others); assert at the call.
- [ ] **Step 4: Run** the Bun tests (PASS). Then build `scripts/native/scriptc/worker.ts` with `ensureScriptc().cli` and diff its output with Bun. Expected: identical, and the process exits.
- [ ] **Step 5: Commit** `feat(native): a node:worker_threads worker host for scriptc builds`.

---

## Phase 3 — Host services off Bun (interfaces and acceptance)

**FFI:** one manifest, two bindings.
- `scripts/native/ffi/symbols.ts` declares every native symbol once: name, C signature, library, callback kinds.
- A generator emits two outputs:
  - the Bun `dlopen` tables the ten `bun:ffi` modules use today;
  - a scriptc `ffi.json` (format 7; formats 5/6 features for foreign-thread callbacks and spans).

**Native modules:** each `bun:ffi` module becomes `…/ffi-bindings.ts` over the generated declarations.

**AudioToolbox's `JSCallback`:** becomes a format-5 retained callback delivered on the event loop.

**Acceptance:**
- the generated Bun tables equal today's hand-written ones (snapshot test);
- `rg "bun:ffi"` in the v1 graph returns only the generated Bun binding module.

**Storage:**
- **What changes:** `native-sqlite-user-fs.ts`, `sqlite-owner.ts`, `record-store.ts` and `ndk-cache.ts` move behind `SqliteHost { open(path): SqliteDb }`. `SqliteDb` offers `exec`, `prepare(sql) → { run, get, all }` and `transaction(fn)`, the subset those four use (enumerated during the task from their call sites).
- **Bun binding:** `bun:sqlite`.
- **scriptc binding:** the SQLite amalgamation built as a static archive (`vendor/sqlite/build.sh`, pinned version, `SQLITE_THREADSAFE=1`) via FFI.
- **Acceptance:** the user-fs test suite runs against both bindings; byte-identical database files from the same operation script.

**Assets:**
- **AssetHost** `{ read(path: string): Uint8Array; url(path: string): string; has(path): boolean }`.
- **Bun binding:** the checkout or `Resources` tree (today's `checkoutAssets`).
- **scriptc binding:** a linked pack. `scripts/native/assets/pack.mjs` writes `assets.bin` plus a sorted index, plus an `.s` file `.incbin`-ing it. The index is read through FFI spans (format 6), so there is no per-byte call.
- **What changes:** the ~130 `fetch(file:)` and ~183 `new URL(import.meta.url)` resource sites in the v1 graph read through AssetHost. Worker and module URLs stay `new URL(…, import.meta.url)`; scriptc resolves them at build time.
- **Acceptance:** the pack builder fails on a referenced-but-missing asset; a test lists every v1 asset reference and asserts each is in the pack; `AssetHost.read` of an unknown path throws naming it.

**Sockets and compression:**
- **WebSocket** for YoreNet relays and Nostr: `SocketHost.webSocket(url)` with the browser `WebSocket` shape. The scriptc binding uses libdatachannel's `rtc::WebSocket`, already in libyore-rtc's static set.
- **Compression:** `CompressionHost` over `node:zlib` if scriptc lowers it (verify first), otherwise over zlib via FFI.
- **Acceptance:** YoreNet connects in a scriptc build (`mocknet` off) and Nostr fetches a note.

**Process model:** `session-supervisor.ts`'s `Bun.spawn` relaunch becomes `child_process.spawn(process.execPath, ["--session", …])` if scriptc supports it (verify), otherwise one process with an in-process session restart.

**Gate:** no `bun:` import and no `Bun.` global in the v1 graph (test scans the graph).

## Phase 4 — No runtime code generation (interfaces and acceptance)

- **Runtime bundles** (`desktop.ts:1208`, `graph-worker.ts:113`): every bundle the v1 set loads becomes a static `import` in a generated `runtime-bundles.ts` keyed by bundle id.
- **CanvasKit** (`canvaskit-surface.ts:86`): import CanvasKit's ESM build statically. The wasm is resolved with `new URL("canvaskit.wasm", import.meta.url)` so scriptc translates it (7.0 MB, Wasm 2.0 clean).
- **AudioWorklet processors (D3):** a processor is a module exporting a class; the graph worker imports processors from a generated registry. App- and Wren-supplied processor source is no longer evaluated. Wren gets a fixed processor vocabulary instead (decided in D3).
- **`node:vm` classic scripts:** only excluded engines use them; they stay excluded until Phase 8.
- **Acceptance:** the v1 graph has zero `new Function`, `eval` and `node:vm` sites (scanner test, plus coverage reporting no SC1090 code-generation diagnostics).

## Phase 5 — Static native libraries (interfaces and acceptance)

- **SDL3:** build with `-DSDL_SHARED=OFF -DSDL_STATIC=ON` (`build-macos-sdl3.mjs` gains a `--static` mode).
- **ANGLE:** build static `libEGL_static`/`libGLESv2_static` targets. `angle.mm`'s `dlopen` becomes direct linkage behind a compile flag, and the Bun build keeps `dlopen`.
- **Skia and RTC:** the shim objects are archived (`libyore-skia.a`, `libyore-rtc.a`) instead of `-dynamiclib`. The FFI manifest lists the archives and the frameworks (`Metal`, `PDFKit`, `AVFoundation`, `Vision`, …).
- **Acceptance:** `otool -L` of a scriptc probe that draws one Skia frame into a window lists only `libSystem` and system frameworks; the probe's frame matches the Bun build's screenshot.

## Phase 6 — Lowering blockers to a compiling desktop

The survey cannot see past preflight. This phase is iterative:

1. Run coverage.
2. Take the largest group.
3. Classify it:
   - a scriptc bug: fork PR with a corpus program, then bump `SCRIPTC_REF`;
   - an unsupported but replaceable pattern in Yore code: fix it in Yore with a test;
   - a design limit: decision for Eric.
4. Repeat.

Track the count in `coverage-baseline.json`; it may only fall. The plan for this phase is written when Phase 4's gate opens, from the first lowering report.

**Acceptance:** `scriptc build scripts/native/desktop-session.ts` succeeds; the binary opens Calc; its screenshot matches the Bun build's apart from the clock.

## Phase 7 — The single file

- **Embed everything the v1 set reads:** fonts, cursors, icons, `.wap` bodies, speech voices, CanvasKit and wasm (scriptc embeds translated wasm itself).
- **Writes:** only the profile directory (`~/Library/Application Support/Yore`).
- **Acceptance (scripted as `scripts/native/scriptc/acceptance.sh`):**
  1. copy the binary alone into an empty directory;
  2. run under `sandbox-exec` denying writes outside the profile and denying reads of the checkout and the old caches;
  3. run the package smoke: Calc, PDF, audio tone, YoreNet connect, Wrench Form App with a locked tool, 20 resizes, clean exit within 5 s of window close;
  4. `otool -L` system-only;
  5. `strings` shows no checkout path.

## Phase 8 — Engines beyond v1 (one task per engine, per D2)

Order by value:

| # | Engine | Work |
|---|---|---|
| 1 | Terminal (ghostty-vt) | rebuild without SIMD |
| 2 | busybox/sh/vim | rebuild with `-sSUPPORT_LONGJMP=emscripten`, no wasm-EH |
| 3 | coreutils | rebuild without SIMD |
| 4 | DOOM | single-threaded rebuild without pthreads |
| 5 | Executor | rebuild in the fork without `-pthread -fwasm-exceptions` |
| 6 | QEMU / Wine | blocked on shared memory: fork scriptc or stay excluded (decision) |

Each task:
- **Rebuild** the engine (in its fork where one exists, per the vendoring rules).
- **Make it buildable for scriptc:**
  - replace its worker host's `new Function`/`importScripts` with static imports;
  - make its worker URL literal.
- **Prove it:**
  - parity smoke against the Bun build;
  - measure frame or instruction throughput against the SIMD build, and report it.
- **Ship:** move the app from `NATIVE_EXCLUDED` to `NATIVE_APP_TABLE`.

## Phase 9 — Parity, performance, CI, switch

- **Parity matrix:** every app in `NATIVE_APP_TABLE` opened in both builds; screenshots compared with the agent-browser/native screenshot workflow.
- **Performance:**
  - cold start, Calc first frame, 60 s resize-and-scroll trace, and memory: scriptc vs Bun;
  - frame-clock watch (`.claude/rules/freeze-diagnosis.md`) on both;
  - any regression over 10% is a blocker.
- **CI:** a `scriptc-native` job on the self-hosted macOS runner:
  - builds the toolchain (cached by `SCRIPTC_REF`);
  - runs coverage, failing on increase;
  - builds the binary and runs `acceptance.sh`.
- **Packaging:**
  - `bun run native:package --scriptc` produces `Yore.app` whose `Contents/MacOS/Yore` is the scriptc binary, with no `Resources/runtime` and no `Resources/native`;
  - the Bun package stays available until Eric switches the default.
- **Acceptance:** all of the above green on two consecutive runs; Eric switches the default.

## Risks

- **Lowering blockers are unmeasured** (Phase 6). They can be large; the fork may grow. The mitigation is the ratcheting coverage count, plus a decision gate whenever a group needs a scriptc design change rather than a fix.
- **scriptc moves fast** (585 commits per release). Rebase the fork per Phase 6 iteration, not continuously.
- **Performance of translated wasm and scriptc code against JSC is unknown.** Measure it in Phase 9, and earlier per engine in Phase 8.
- **Native-thread callbacks** (audio, camera, RTC) are the likeliest source of crashes. Review Focus 5 covers them.
