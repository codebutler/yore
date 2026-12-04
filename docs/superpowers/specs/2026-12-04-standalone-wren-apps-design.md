# Standalone Wren apps — design

## Intent

A Wrench app (a `.wap`, e.g. Calc) packaged on its own should be a Mac app the
same way a native TypeScript app now is (`2026-11-24-standalone-apps-design.md`):
real windows, real files, a menu bar, and **only what it uses**. Today a Wrench
package boots the entire YoreOS desktop and every Wren binding, so the Bun
build refuses it and the ScriptC build fails on browser-only code. This is the
standalone-apps work finished for the other half of Yore's apps.

"Compile" here means **bundle the Wren interpreter with the program** (Eric's
pick, 2026-12-04). The `.wap` runs on the same Wren VM it runs on in YoreOS.

## Goals

1. A `.wap` package runs on `createSingleAppRuntime`
   (`shell/platforms/macos-app/runtime.ts`), the runtime native apps use. The
   desktop runtime (`shell/platforms/yoreos.ts`) is not in its graph.
2. The package carries only the Wren bindings its program can reach. The
   build reads the program's `import "<module>" for …` lines and closes over
   every module whose classes those modules can hand back. It binds that set
   through the existing reduced source (`GeneratedBindingsSource`,
   `complete: false`, `sdk/wren/generated-bindings-source.ts`).
3. Service bindings come from the same import-graph selection native apps use
   (`scripts/native/scriptc/standalone/service-bindings.ts`), run over the
   generated per-module host files the program reaches. So a Wrench app gets
   the clipboard, link opener and so on exactly when its code needs them.
4. The Bun build (`build-app.ts --bun`) builds `.wap` packages. The Bun
   launcher starts a Wren worker over the `wrenWorkers` seam. The existing
   `scripts/native/scriptc/standalone/wren-worker.ts` is ScriptC-only (it
   reads assets with `calc_read_font`, loads wasm through Wasmtime over
   `node:ffi`, and uses static Skia), so the Bun worker is a new entry built
   from the shared parts (`sdk/wren/worker-protocol.ts`, the VM engine), with
   `wren.wasm` loaded by Bun's own WebAssembly. It carries no drawing surface
   in this round.
5. A Wren program that reaches a module outside its set (a dynamic path the
   static read missed) fails loudly: "<module> is not available in a
   standalone app". It never loads the full bindings and never fails silently.
6. A size gate like Glyphs': standalone Calc's graph has no
   `shell/app-providers.ts`, `shell/wrap-app-provider.ts`, `shell/file-manager/`
   or `shell/platforms/yoreos.ts`, and no Wrench IDE code (designer, debugger,
   language service, edit-and-continue).

## Scope of this round (Eric, 2026-12-04)

- **Form apps first.** Calc, Tasks, Telnet and Porthole: Wren programs that
  build windows from toolkit widgets and do not draw on a Wren-painted
  canvas. A packaged program that reaches Wren drawing (a `Canvas` painted
  from Wren: Clock's face, the games) fails with "Wren drawing is not
  available in a standalone app"; native Skia drawing in the Wren worker is
  the next round.
- **No Wrench libraries yet.** A `.wap` whose program imports `@libraries/…`
  (Hearts, Solitaire: `Card Table.wrench`) is refused at build time with a
  message naming the library. Carrying libraries in the package is a later
  round.

## Non-goals

- Translating Wren to TypeScript or native code. That is a separate, much
  larger project.
- Wrench's developer tools in a packaged app: the debugger, Immediate,
  edit-and-continue and the design preview. A packaged app only runs.
- The ScriptC build of a `.wap`. It follows once Bun works; it additionally
  needs the Wren wasm under Wasmtime. The design must not preclude it.
- Windows or Linux standalone platforms.

## Anti-goals

- Any branch on an app id, `.wap` name or Wren class name in the runtime,
  build or bindings selection (CLAUDE.md, and
  `feedback_wren_runtime_no_widget_special_cases`).
- Falling back to the full bindings, or to the desktop runtime, when the
  static set is incomplete. The fallback would hide the bug it exists for.
- A Wren-side module allowlist maintained by hand. The set is derived.

## Constraints

- Wren bindings are generated (`scripts/build-wren-bindings.mjs`). Any data
  the build needs (which module a class lives in, which classes a member
  returns or takes) comes from the generator's IR or the generated
  descriptors, never from a hand-written table.
- Wren's import resolution: a program imports `"system/files"`, `"gui/toolkit"`
  etc. and its own units (`@libraries/…`, other files of the project). The
  generated bootstrap's `ClassModules_` loads a class's module when a handle
  of that class arrives unimported. The closure must include those modules
  (Goal 2), or a returned handle fails at arrival.
- `.wap` apps keep their behaviour in YoreOS. Nothing here changes how the
  desktop runs Wren.
- Platform rules (`.claude/rules/platform-layering.md` "Platforms"): the
  macOS root binds; seams not provided are `unavailable()`; the seam registry
  stays accurate.

## Approaches

1. **Bundle the interpreter on the single-app runtime (chosen).** The `.wap`,
   `wren.wasm` and the run-time half of the Wrench runtime ship with the
   single-app runtime; bindings are reduced by static analysis. It reuses
   pieces that exist (worker seam, reduced bindings slot, service-bindings
   selection, the `.wap`→`AppManifest` rows of `shell/wrap-app-manifest.ts`)
   and runs Wren exactly as YoreOS does. Cost: the interpreter and the form
   runtime are in every Wrench package.
2. **Keep the full desktop runtime for Wrench packages, make it build.**
   Today's shape, with the browser-global leaks fixed for native hosts. It
   is the smallest change, but every Wrench app would ship the whole desktop,
   which is what the standalone work set out to stop.
3. **Translate Wren to TypeScript and compile natively.** No interpreter at run
   time, and ScriptC gets a second language. But fibers, dynamic dispatch and
   the debugger hooks would have to be rebuilt in a translator; that is a
   research project.

## How it fits together (decided)

- **Build** (`build-app.ts`, for a `.wap`):
  1. Parse the project (`sdk/wren/runtime/project-read.ts`).
  2. Collect its Wren imports from the **prepared** program
     (`prepareProgram`, `sdk/wren/runtime/program-source.ts`), not only the
     user's files: the prelude always adds `system/program`,
     `system/wallpaper` and `std/color`, and adds `system/tray`,
     `gui/commands`, `gui/form` and others per project; `control-source.ts`
     imports each placed control type's module and `std/font`. Then close
     over generated
     modules: each imported module, plus every module owning a class that a
     reached module's members return, take as a record field, or pass to a
     block. Use the descriptors' class references.
  3. Emit a reduced bindings module importing only those
     `sdk/wren/generated/<module>/host.ts` files, plus the hand-written
     library modules (`std/json`, `std/signal`, …) the program imports.
  4. Run `reachedBindings` over that emitted module together with the Wrench
     run-time entry, so service bindings follow what the reached host files
     import.
  5. Emit `main.ts` that registers the package's one `.wap` app (its
     `installedWrapRows` manifest) as `createSingleAppRuntime`'s catalog and
     binds the reduced source and the Wren worker.
- **Run time:** the manifest's `module()` is `made-app.ts`'s
  `installedAppModule` → `startRun` (`sdk/wren/runtime/runtime.ts`).
  Everything that path imports from the IDE side (debugger, edit-and-continue,
  design preview, language service) is cut at the composition, the same way
  Task 3 of the single-app plan cut speech and the file manager. It moves
  behind a seam the YoreOS root binds and a packaged app leaves
  `unavailable`.
- **Missing module (Goal 5):** today an incomplete bindings source refuses at
  the host call ("is unavailable in …", `sdk/wren/stdlib.ts`) while the Wren
  source of every generated module is still served. The module loader changes
  so the reduced source serves only the modules the package carries: a
  missing one is a compile error at the `import` naming the module, and
  `Runtime.modules` / `RuntimeModules_` list only the carried set.
- **"No designer" means Wrench's designer UI.** Building controls at run time
  needs the generated designer metadata (`sdk/wren/generated/designer/`); that
  stays. (Builder check, 2026-12-04.)
- **One Wrench package path.** `shell/platforms/macos-app/wrench-runtime.ts`
  (the full-desktop Wrench runtime) is deleted, along with
  `AppPackage.wrenchRuntime`; ScriptC Wrench packages move onto the same
  reduced runtime, whose ScriptC build stays a non-goal here. The "Platforms"
  section of `.claude/rules/platform-layering.md` is updated. *(My call: two
  Wrench package paths would drift, and the full one is what this replaces.)*
- **Packaged entries are apps.** A `.wap` entry of kind `wallpaper` or
  `saver` (Serpent has one) is not packaged; the build lists it as skipped
  with the reason. `createSingleAppRuntime` has no desktop layer. *(My call.)*

## Left to the builder

- The exact representation of the class-reference closure (from the
  generator's IR in `sdk/wren/gen/` or the emitted descriptors), so long as it
  is derived and tested against every shipped `.wap`.
- How `startRun`'s IDE-only dependencies are split, so long as YoreOS
  behaviour is unchanged and the size gate (Goal 6) holds.
- The size bound for Calc's graph: measure, then set it with headroom, as the
  Glyphs gate did (record the measured number in the test).
- Verification: build Calc.app with Bun, launch it, do arithmetic, and
  compare a screenshot with Calc in YoreOS. Run every shipped `.wap`'s
  closure through a test that its imports resolve.
