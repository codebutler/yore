# YoreUI internal primitive refactor and package reorganization

**Status:** Draft and deferred — do not implement until the independent GUI SDK
DOM API removal checklist is complete and merged, every deferred
Window/WebView/platform/system DOM boundary has an explicit user-approved
disposition, this plan is rebased onto that result, and the rebased plan is
explicitly approved

**Superseded in part:** the directory tree this plan proposes is replaced by
§ 2 of `2026-09-24-ts-tree-reorg.md`, which has landed (`sdk/{std,gui,system,net,lib,wren,platform}`,
`apps/`, `shell/`, public = no `internal/` segment). Rebase any remaining
work onto that layout.

This plan covers only the YoreUI internal primitive refactor and workspace
reorganization. The linked prerequisite covers the GUI SDK public DOM surface
and complete removal of the `El` family. Completing that checklist
alone does **not** release this plan: its deferred
Window/WebView/platform/system rows must first receive an explicit disposition.
This plan makes no public API change after taking the final post-removal
compatibility snapshot.

The first independent prerequisite is the
[GUI SDK and El DOM API removal checklist](./2026-08-16-yoreui-dom-public-api-removal.html).

Finish and merge that project first. Then stop: do not begin this plan while any
deferred Window/WebView/platform/system boundary lacks a user-approved
disposition. Once that condition is satisfied, rebase this plan and its branch
onto the resulting repository, regenerate every baseline/API/app snapshot, and
review this plan again before implementation. Do not run the two plans on the
same branch, in the same PR, or concurrently.

## Goal

Refactor YoreUI's internals so its existing public API is backed by
platform-independent visual primitives and a private DOM implementation, then
reorganize the repository into standard Bun workspace packages.

This is an internal architecture and source-organization project. It is **not**
an application rewrite, a YoreUI redesign, or a public API migration.

The browser runtime remains source-only: TypeScript is still transformed by the
service worker and there is still no emitted build tree.

## Non-negotiable hard requirements

These requirements override every implementation detail later in this plan.

### Preserve the public YoreUI API

- Existing YoreUI exports, class names, constructors, methods, overloads,
  parameter types, return types, and observable behavior remain unchanged.
- Existing applications must compile and run against the refactored YoreUI
  without being adapted to a new widget vocabulary.
- Do not remove, rename, narrow, or relocate a public operation merely because
  a different primitive vocabulary would be cleaner.
- The primitive layer is private implementation machinery beneath YoreUI. Its
  smaller contracts do not redefine the app-facing API.
- If an existing YoreUI operation cannot be implemented faithfully over the
  proposed primitives, stop immediately, make no further runtime edits, and
  explain the exact incompatibility. Do not change callers.
- No public API change is permitted in this plan. There is no exception that a
  writer may approve by updating a manifest, worklog, primitive design, or
  caller.
- Preservation means editing the existing implementation in place. It does not
  mean adding a compatibility layer around a different API.

### Freeze application behavior and source

- During the internal refactor, `js/apps/**` (later `packages/apps/**`) has zero
  source changes of any kind.
- During the package move, applications may change **only** through exact file
  relocation and deterministic static import, export, type-import, and dynamic
  import module-specifier path rewrites.
  No other token, comment, formatting, type, declaration, or runtime statement
  may change.
- No app layout, behavior, lifecycle, styling, event flow, ownership, or feature
  may be rewritten, deleted, substituted, or replaced with a placeholder.
- No app-specific workaround may be added to YoreUI, primitives, or a DOM
  implementation.
- A required semantic app edit is evidence that the internal refactor is wrong.
  Stop immediately and explain why rather than editing the app.

### Do not rename for aesthetics

- Do not rename files, directories below their package ownership root, exported
  symbols, classes, methods, parameters, local variables, CSS hooks, tests, or
  concepts merely to make the new layout look cleaner.
- The package move changes only the ownership prefix and the module specifiers
  that must change as a consequence. Existing basenames and relative internal
  organization stay intact unless a concrete destination collision makes that
  impossible.
- A required collision rename is a stop-and-review event. It must be justified
  individually before editing and added to the application/public API freeze
  fixtures when applicable.
- Do not combine formatting, cleanup, terminology changes, or unrelated file
  moves with the package migration. Diff minimization is an acceptance
  requirement, not a reviewer preference.

### No facade, wrapper, adapter, or compatibility layer

- Do not add a public facade in front of YoreUI.
- Do not add wrapper functions, wrapper classes, adapters, bridges, aliases,
  forwarding methods, forwarding modules, overload bridges, dual signatures,
  deprecated paths, or fallbacks.
- Do not keep a new API behind the old API. The existing API and existing
  YoreUI classes are the implementation surface being refactored in place.
- Existing constructors and methods directly use their new internal primitive
  state; applications continue calling those same constructors and methods.
- If direct in-place implementation cannot preserve an API exactly, stop
  immediately and report the blocker. Do not introduce an indirection layer and
  do not edit applications.

### Make compatibility and app freeze mechanical gates

Before runtime implementation begins:

1. Generate and review a checked-in manifest of YoreUI's public exports and
   signatures from the clean baseline.
2. Generate a compiler-backed TypeScript compatibility contract that imports
   the real YoreUI entry point and proves the clean constructor, method,
   overload, parameter, return, chaining, and exported-type shapes against the
   current implementation.
3. Add `check:yoreui-public-api`, which runs that TypeScript contract and the
   exact signature-manifest comparison and fails on any public API delta.
4. Add `check:apps-frozen`, which fails on any changed application content.
   During the package move it may normalize only the source ranges containing
   validated static import, export, type-import, and dynamic import module
   specifiers, then requires every remaining byte/token to match the clean
   baseline at its relocated path.
5. Run both checks after every implementation edit and as part of the standard
   typecheck/CI gate.
6. Keep the existing application typecheck as a required compatibility test;
   apps compile unchanged.

The API snapshot is a ratchet, not documentation generated after the fact. A
writer may not update the snapshot to make an implementation change pass. A
snapshot delta or application-freeze failure is an immediate stop condition,
not migration work to assign to another writer.

### TypeScript compiler is the primary compatibility gate

- TypeScript 7 project checking with `--noEmit` is required throughout the
  migration, not only at the end.
- Record a clean full-repository TypeScript result before implementation.
- After every implementation slice, run the complete workspace/root TypeScript
  check and require exit code zero before any further edit begins.
- Compile all unchanged applications against the current YoreUI implementation
  on every full check. Their compilation is the most important public-API
  compatibility fixture.
- Compile the generated public-API contract against the real source entry point
  on every full check.
- Package configs use directory globs. No production source may be omitted from
  typechecking, and adding a source file automatically brings it into a project.
- A focused or filtered compile may help diagnose a failure, but it never counts
  as a passing gate and never authorizes the next slice.
- Capture the actual compiler process's version, command, exit status, and full
  diagnostics. A yielded, timed-out, truncated, filtered, or still-running
  process is not a pass.
- Serialize compiler runs; do not run competing TypeScript processes against a
  changing worktree.
- The first compiler error stops the slice. Fix or revert that slice before
  continuing; never accumulate a known diagnostic backlog.
- Do not silence compiler failures with `any`, unsafe `unknown` conversion,
  assertions, non-null assertions, `@ts-ignore`, `@ts-expect-error`, ambient
  declarations, compatibility overloads, relaxed compiler options, source
  exclusions, production file lists, or `skip`/allow-list ledgers.
- Do not edit the API contract, signature manifest, app source, or TypeScript
  configuration merely to make an incompatible implementation compile.

### Start from a known-good baseline

- Quarantine the current failed worktree before recovery.
- Restore the branch to its clean starting revision.
- Run all four repository CI gates and a representative desktop browser smoke.
- Record exact baseline results before making a new runtime or package edit.
- If the clean baseline is red, diagnose that independently before starting
  this plan.

### Independent prerequisite and rebase gate

The DOM public API removal plan must be complete before this plan starts. Its
merge commit becomes this plan's clean baseline. At rebase time:

- remove stale assumptions derived from the pre-removal API;
- regenerate the YoreUI public API/signature manifest from the new baseline;
- regenerate the application freeze snapshot from the new baseline;
- rerun all four repository CI gates and browser/visual baselines; and
- obtain explicit review that this plan contains no leftover DOM-API migration
  work.

After that rebase, the new YoreUI API is frozen absolutely and application
source may change only for package import paths and exact relocation.

The prerequisite branch must also have completed EL-01 through EL-07 from the
GUI SDK and El DOM API removal checklist. Before this plan generates either
freeze snapshot, production source must have zero declarations, imports, type
positions, constructions, or public signatures for `El`, `ElRoot`, `createEl`,
and `wrapEl`, and zero calls or declarations for `Widget.__deprecated_el`.
This plan must not snapshot those APIs and must not recreate them as primitive
handles, compatibility exports, or renamed node wrappers.

At that baseline, the existing Widget implementation is still directly
DOM-backed with a private/protected `HTMLElement` node. That is intentional:
Plan 1 merges the GUI-owned `El` behavior into Widget but does not attempt the
internal primitive decoupling. This plan performs that later in place, beneath
the frozen public Widget API, and moves the resulting native implementation to
`@yore/primitives-dom`.

### Keep the implementation team small

- One lead/writer owns implementation and integration.
- One reviewer is read-only and reviews architecture, the first slice, and the
  final diff.
- A third agent may perform a bounded read-only inventory or transformation
  audit only. It does not edit runtime code.
- Never run multiple implementation writers concurrently.
- Never assign overlapping file ownership.

### Stop on red

- After each small slice, run API compatibility, app freeze, lint, formatting,
  typechecking, focused tests, and the relevant real-browser behavior.
- Do not begin another slice while any required gate is red.
- Do not accumulate a diagnostic backlog.
- A focused test does not override a failing application, desktop smoke, or
  repository gate.
- A focused TypeScript command does not override the full TypeScript gate.

## Required end state

- Repository source is organized under `packages/` as Bun workspaces.
- YoreUI's existing public API and application behavior are preserved.
- YoreUI depends internally on platform-independent primitive types.
- Primitive and YoreUI packages have no DOM-native identity types, DOM globals,
  or DOM operations. Non-DOM browser/worker value types present in the frozen
  post-Plan-1 API are not silently removed by this plan.
- No package defines or exports `El`, `ElRoot`, `createEl`, `wrapEl`, or a
  renamed generic native-node handle/factory.
- The DOM primitive implementation privately owns nodes, events, CSS,
  selection, focus, measurement, observers, drawing, and hosted web content.
- Existing application source differs only by mechanically required package
  import paths and file relocation.
- Applications and YoreUI typecheck without DOM ambient libraries.
- There is one installed, immutable, complete `PlatformFactory`, including its
  primitive implementation; there is no second primitive-only singleton.
- The runtime remains source-only and service-worker transformed.
- There is no build step or emitted application tree.

## Target workspace packages

The final repository uses these package owners. Add another package only when a
reviewed import inventory proves a coherent domain; never create a generic
leftovers package.

### `@yore/foundation`

Small universally shared values: `YoreError`, lifecycle types, identifiers,
events, and basic records.

### `@yore/primitives`

Platform-independent visual primitive types and the complete primitive
factory interface. It owns no global installation slot and exposes no
DOM-native values.

### `@yore/primitives-dom`

The DOM implementation of `@yore/primitives`. Nodes and browser behavior stay
private to this package.

### `@yore/ui`

The existing public YoreUI API, implemented internally over
`@yore/primitives`. This replaces the old GUI source location without changing
its public widget API.

### `@yore/vfs`

Virtual filesystem, paths, mounts, metadata, storage formats, and filesystem
protocols.

### `@yore/net`

YoreNet, routing, transports, network models, and protocols.

### `@yore/app-runtime`

App manifests, registry, launching, associations, activities, lifecycle, and
process-like state.

### `@yore/platform`

Platform-independent non-visual service contracts such as storage, clipboard,
local-file selection, media, timing, and system information. It also owns the
single immutable `PlatformFactory` slot. `PlatformFactory` contains the
complete service implementation and a `PrimitiveFactory`; this is the only
runtime implementation-selection mechanism.

### `@yore/platform-dom`

Generic DOM implementations of the non-visual contracts in `@yore/platform`.
It is never imported by applications or YoreUI and never imports an
application or app-specific implementation.

### `@yore/desktop`

Platform-independent YoreDE behavior: session and desktop models, window
policy, taskbar, launcher, dialogs, notifications, and activities.

### `@yore/desktop-dom`

The document host that supplies DOM primitive/platform implementations, owns
page startup and mounting, and starts YoreDE. It owns the one complete
`DomPlatformFactory` because this is the only DOM layer allowed to compose the
generic DOM services, primitive implementation, desktop host, and specialized
app DOM owners.

### `@yore/apps`

The existing applications, moved without semantic rewrites. Apps consume the
same YoreUI API from `@yore/ui`.

### `@yore/app-hosts-dom`

Specialized DOM integrations for existing emulator engines, third-party
renderers, hosted documents, and unusual drawing/media owners. Their contracts
are finite and app-neutral; no implementation may inspect or branch on an app
identity.
This package does not expose a general native handle to applications and is
never imported by applications, YoreUI, or a generic implementation package.
It may contain only concrete implementations of finite contracts frozen by
Plan 1. It is imported only by the concrete `DomPlatformFactory` implementation
inside `@yore/desktop-dom`; there is no public bundle, second installation
slot, lookup registry, conditional selection, or application-name branch.

### `@yore/workers`

Worker entry points and worker-owned dependencies.

Shared TypeScript configs live under `config/typescript/`:

- `base.json`: strict ES without DOM ambient libraries;
- `dom.json`: base plus DOM and DOM iterable;
- `worker.json`: worker globals;
- `bun.json`: repository tooling.

The root `bun run typecheck` discovers every workspace and runs TypeScript 7
with `--noEmit` for each applicable environment plus the compiler-backed public
API contract and unchanged application project. It must fail if a workspace is
missing, a source is unowned, or a package check is skipped.

## Resulting directory structure

This is the target ownership tree for review. Ellipses mean existing files keep
their current basenames and relative grouping; they do not authorize a rename
or a new abstraction.

```text
.
├── index.html
├── package.json
├── bun.lock
├── sw.js
├── config/
│   └── typescript/
│       ├── base.json
│       ├── dom.json
│       ├── worker.json
│       └── bun.json
├── packages/
│   ├── foundation/
│   │   ├── package.json                 # @yore/foundation
│   │   ├── tsconfig.json
│   │   └── src/
│   │       └── ...                      # existing low-level value modules
│   ├── primitives/
│   │   ├── package.json                 # @yore/primitives
│   │   ├── tsconfig.json                # no DOM library
│   │   └── src/
│   │       ├── index.ts                 # platform-neutral contracts
│   │       ├── factory.ts               # PrimitiveFactory interface only
│   │       └── ...
│   ├── primitives-dom/
│   │   ├── package.json                 # @yore/primitives-dom
│   │   ├── tsconfig.json                # DOM library
│   │   └── src/
│   │       ├── index.ts
│   │       ├── dom-primitive-factory.ts
│   │       └── ...                      # all primitive node/event/CSS code
│   ├── ui/
│   │   ├── package.json                 # @yore/ui
│   │   ├── tsconfig.json                # no DOM library
│   │   └── src/
│   │       ├── toolkit.ts               # existing public YoreUI surface
│   │       ├── reactive.ts
│   │       ├── view.ts
│   │       └── ...                      # existing sdk/gui basenames retained
│   ├── vfs/
│   │   ├── package.json                 # @yore/vfs
│   │   ├── tsconfig.json
│   │   └── src/
│   │       └── ...
│   ├── net/
│   │   ├── package.json                 # @yore/net
│   │   ├── tsconfig.json
│   │   └── src/
│   │       └── ...
│   ├── app-runtime/
│   │   ├── package.json                 # @yore/app-runtime
│   │   ├── tsconfig.json
│   │   └── src/
│   │       └── ...
│   ├── platform/
│   │   ├── package.json                 # @yore/platform
│   │   ├── tsconfig.json                # no DOM library
│   │   └── src/
│   │       ├── factory.ts               # PlatformFactory interface + getter
│   │       ├── install.ts               # one-time complete-factory install
│   │       └── ...                      # platform-neutral service contracts
│   ├── platform-dom/
│   │   ├── package.json                 # @yore/platform-dom
│   │   ├── tsconfig.json                # DOM library
│   │   └── src/
│   │       └── ...                      # generic DOM service implementations
│   ├── desktop/
│   │   ├── package.json                 # @yore/desktop
│   │   ├── tsconfig.json                # no DOM library
│   │   └── src/
│   │       └── ...                      # YoreDE policy and state
│   ├── desktop-dom/
│   │   ├── package.json                 # @yore/desktop-dom
│   │   ├── tsconfig.json                # DOM library
│   │   ├── boot.js                      # pre-SW bootstrap, moved from root
│   │   └── src/
│   │       ├── main.ts                  # sole document composition root
│   │       ├── dom-platform-factory.ts  # complete concrete factory
│   │       ├── start.ts                 # loaded only after factory install
│   │       └── ...                      # document mounting and DOM shell
│   ├── apps/
│   │   ├── package.json                 # @yore/apps
│   │   ├── tsconfig.json                # no DOM library
│   │   └── src/
│   │       ├── amp/
│   │       ├── calendar/
│   │       ├── filer/
│   │       └── ...                      # all existing app trees unchanged
│   ├── app-hosts-dom/
│   │   ├── package.json                 # @yore/app-hosts-dom
│   │   ├── tsconfig.json                # DOM library
│   │   └── src/
│   │       └── ...                      # existing specialized DOM owners
│   └── workers/
│       ├── package.json                 # @yore/workers
│       ├── tsconfig.json                # worker library
│       └── src/
│           └── ...                      # existing worker entrypoints
├── scripts/
│   └── ...                              # repository checks and test harnesses
└── docs/
    └── ...
```

No runtime source remains under the old `js/` or `sdk/` ownership roots after
the atomic package move. There are no forwarding files at the old paths.

## DOM composition root and singleton factory

### Exact entrypoint

The sole TypeScript document entrypoint and composition root is:

`packages/desktop-dom/src/main.ts`

`index.html` loads `packages/desktop-dom/boot.js`. That plain JavaScript file
does only the pre-TypeScript service-worker/control bootstrap currently owned by
root `boot.js`; after control is established it dynamically imports
`packages/desktop-dom/src/main.ts`.

`main.ts` has exactly one responsibility before startup:

1. import the complete `PlatformFactory` installation seam from
   `@yore/platform/install`;
2. import the concrete `DomPlatformFactory` from the sibling
   `./dom-platform-factory.ts` implementation;
3. instantiate that concrete DOM platform factory once;
4. install it once as the immutable process/realm singleton; and
5. only then dynamically import `./start.ts`.

`DomPlatformFactory` directly constructs and owns its `DomPrimitiveFactory`,
generic DOM services, desktop host, and any finite specialized DOM owners. It
is the actual complete implementation, not a facade over another factory.
There is no separately installed primitive factory, service registry,
per-operation provider, fallback, or second selection mechanism.

`start.ts` owns the moved contents of today's `js/main.ts`. The dynamic import
is mandatory: static imports are evaluated before `main.ts` executes and could
evaluate YoreUI or desktop modules before the factory is installed.

Conceptually, the entire composition root is this direct construction—not a
facade, wrapper, adapter, provider registry, or fallback:

```ts
import { installPlatformFactory } from "@yore/platform/install";
import { DomPlatformFactory } from "./dom-platform-factory.ts";

installPlatformFactory(new DomPlatformFactory(document));
await import("./start.ts");
```

The constructor itself directly imports and constructs the reviewed concrete
implementations assigned to `@yore/primitives-dom`, `@yore/platform-dom`, and
`@yore/app-hosts-dom`. Those are private implementation dependencies, not
runtime-selectable providers. Only `main.ts` constructs the complete factory;
the ownership and startup ordering above are fixed.

### Import and construction restrictions

- Applications import `@yore/ui` and other non-DOM domain packages only. No
  file under `packages/apps/` may import any package whose name ends in
  `-dom`, by bare specifier, relative path, dynamic import, type import, or
  re-export.
- Applications also may not import `@yore/platform/factory` or
  `@yore/platform/install`. They keep calling the frozen public platform
  functions; those existing function bodies directly use the installed
  complete factory. Package `exports` and the import-graph gate enforce these
  internal subpath restrictions.
- `@yore/ui` imports `@yore/primitives` for contracts and `@yore/platform` for
  the installed complete factory. It never imports
  `@yore/primitives-dom`, `@yore/platform-dom`, `@yore/desktop-dom`, or
  `@yore/app-hosts-dom`.
- Only `packages/desktop-dom/src/main.ts` may import the production platform
  installation seam or construct `DomPlatformFactory`.
- Only `packages/desktop-dom/src/dom-platform-factory.ts` may import or
  construct `DomPrimitiveFactory` or import concrete implementations from
  `@yore/app-hosts-dom`. It defines the class but never instantiates or installs
  it; only `main.ts` does that.
- No other module may install, replace, reset, lazily choose, or conditionally
  select a platform or primitive factory. A second installation throws
  synchronously.
- Tests use a separate test realm/process and install one complete in-memory
  `PlatformFactory` before importing YoreUI. Production has no reset API. The
  source gate has an explicit test-only installer allowlist; this does not
  weaken the one-file production allowlist.
- All source that imports DOM globals, DOM native types, or a `-dom` package is
  owned by a package whose own name ends in `-dom`. Worker globals are owned by
  `@yore/workers` and are not DOM access.
- `@yore/primitives` contains interfaces only. `@yore/platform` contains the
  one immutable complete-factory slot. Neither contains DOM implementation nor
  imports any `-dom` package.

### Mechanical enforcement

The compiler and import graph must make this boundary fail closed:

- non-DOM packages compile with TypeScript's ES library and no DOM ambient
  library;
- each `-dom` package compiles in its own DOM-enabled TypeScript project;
- `packages/apps` compiles unchanged in the non-DOM application project;
- a repository import-graph check rejects every app-to-`-dom`, UI-to-`-dom`,
  reverse primitive dependency, unauthorized installer import, and second DOM
  factory construction;
- the production check allows only `packages/desktop-dom/src/main.ts` to import
  the installation seam or instantiate `DomPlatformFactory`, and only
  `packages/desktop-dom/src/dom-platform-factory.ts` to define that class and
  import/construct its concrete DOM implementations; test-only in-memory
  installer imports are separately enumerated and cannot import a DOM factory;
- the gate is mutation-tested by deliberately adding each forbidden import and
  a second installation, proving both the TypeScript/project checks and import
  graph check fail before implementation begins.

## Dependency direction

- `foundation` is the lowest shared layer.
- `primitives` depends only on platform-independent lower layers.
- `primitives-dom` implements `primitives`; the reverse import is forbidden.
- `platform` depends on `foundation` and primitive contracts and owns the
  complete `PlatformFactory` interface/singleton slot.
- `platform-dom` implements generic `platform` services and does not import
  app-specific packages.
- `ui` depends on `primitives` and `platform`, never a `-dom` package.
- `apps` depend on `ui`, app-runtime, and domain packages; apps never import a
  DOM implementation package.
- `desktop-dom`, `primitives-dom`, `platform-dom`, and `app-hosts-dom` are the
  explicit DOM owners. Every source file that names a DOM global or native DOM
  type must be inside one of those packages.
- `desktop-dom` is the sole top-level DOM composition owner. Its concrete
  `DomPlatformFactory` may depend on `primitives-dom`, `platform-dom`, and
  `app-hosts-dom`; none of those packages may import `desktop-dom` or one
  another merely to select an implementation.
- No DOM package is imported into a no-DOM package.
- No package depends on runtime workspace links in `node_modules`; page code
  resolves source packages through the import map, while workers/service
  workers/worklets use relative `.ts` paths.

## YoreUI internal architecture

### Primitive vocabulary

Primitive contracts are measured from the existing YoreUI implementation, not
invented by rewriting apps. Expected internal owners include:

- identity/lifecycle;
- Box, Grid, Overlay, and Scroll layout owners;
- Text, Button, Input, Image, Icon, Link, Toggle, Choice, Progress, and Range;
- Drawing, Audio, Video, CodeEditor, sandboxed web content, and WebView;
- constrained static/data-table and icon-grid owners;
- platform-independent geometry, color, input, accessibility, and event
  values;
- one complete `PlatformFactory`, containing one `PrimitiveFactory`, installed
  exactly once.

This list may grow only when an existing YoreUI implementation need proves a
missing internal capability. It does not create a new application API.

### Direct in-place implementation preservation

- Existing YoreUI classes remain the classes applications instantiate and
  extend. Their identity and inheritance behavior do not change.
- Existing constructors and methods remain present with identical signatures,
  return values, chaining behavior, side effects, ordering, and lifecycle.
- Edit those existing method bodies and private fields directly to use
  primitive state. Do not interpose a new public object or compatibility
  function.
- A method may directly coordinate multiple private primitive operations inside
  its existing body. That is implementation, not an adapter and not a new API.
- Likewise, an existing public platform function may directly call the one
  installed `PlatformFactory` operation from its existing body. The plan adds
  no second public function, forwarding module, alternate signature, or
  old/new path; the frozen function itself remains the implementation surface.
- DOM-native objects never enter a public signature. Non-DOM platform types in
  the frozen post-Plan-1 signature manifest remain unchanged.
- DOM nodes remain private fields of DOM implementation objects.
- Applications never retrieve a node, primitive implementation, or replacement
  controller.
- Missing internal behavior requires revising the private primitive design. If
  exact behavior still cannot be preserved, stop immediately and explain why.

### Runtime construction

- `packages/desktop-dom/src/main.ts` installs one immutable, complete
  `PlatformFactory` before it dynamically imports `start.ts`; YoreUI and apps
  cannot be evaluated before that installation. Its contained primitive
  factory is not separately installed.
- Construction before installation or a second installation fails
  immediately.
- Tests install an in-memory implementation once per realm.
- Asynchronously backed widgets remain fully functional from construction and
  privately queue/await their dependencies.
- No readiness stub, fallback renderer, host element, provider callback, or
  native resource enters the public YoreUI or primitive API.

### Absolute internal prohibitions

- No second widget tree or parallel old/new implementation.
- No DOM-native object in primitive or YoreUI signatures.
- No native extraction API (`hostEl`, `nativeEl`, `.raw`, unwrap functions, or
  equivalents).
- No native casts used as an architectural escape path.
- No app-specific branch in primitives or YoreUI.
- No operation-by-operation browser service registry.
- No generic native class/attribute/style/event operation in primitive
  contracts. Existing YoreUI public operations are implemented above the
  primitives without leaking that generic representation downward.
- No copied native implementation left active beside its new owner.

## Package migration rules

- Land the workspace reorganization as one reviewed mechanical move, not
  parallel old/new package trees.
- Move each source file once with `git mv`; never copy it into a second package.
- Use one reviewed ownership manifest assigning every tracked source to exactly
  one package.
- Use one temporary, idempotent Bun migration tool.
- The tool validates missing sources, duplicate ownership, destination and
  case-folding collisions before editing.
- It rewrites static imports, exports, dynamic imports, type imports, and
  non-module runtime paths by source range.
- It uses package imports for page modules and relative `.ts` imports for
  isolated workers, service workers, worklets, and hosted documents.
- It verifies every rewritten import resolves to tracked source.
- Review the complete dry-run report before applying it.
- Run the tool a second time and require zero changes.
- Delete the temporary tool and ownership manifest before merge.
- Add no forwarding modules, aliases, duplicate source locations, or
  compatibility import paths.

For applications, the migration report must prove that the source is unchanged
after normalizing only validated static import, export, type-import, and dynamic
import module-specifier ranges. Formatting, comments, declarations,
expressions, and every other token must be identical. Any other application
delta fails `check:apps-frozen` and stops the project.

## Execution

### 0. Recover and establish the baseline

1. Confirm the independent DOM public API removal plan is merged and green.
2. Rebase this plan and its implementation branch onto that exact merge commit.
3. Run `bun run lint`, `bun run format:check`, `bun run typecheck`, and
   `bun test`.
4. Run a real browser desktop smoke with representative windows, menus,
   dialogs, text input, drawing, WebView, persistence, and screenshots.
5. Record exact results. Do not proceed until the baseline is green.

### 1. Inventory without runtime edits

1. Generate the existing YoreUI public API/signature manifest.
2. Inventory YoreUI's native implementation operations and assign each to
   YoreUI, a primitive, or a private DOM owner.
3. Generate the complete import/runtime-entry graph.
4. Assign every tracked source to one target workspace package.
5. Review ambiguous ownership and primitive needs before editing.
6. Have the read-only reviewer approve the API snapshot, primitive ownership,
   and package ownership manifest.

### 2. Install the hard gates first

1. Add `check:yoreui-public-api` using the clean API manifest.
2. Make `check:yoreui-public-api` compile the generated baseline type contract
   against the real YoreUI source with TypeScript 7.
3. Add `check:apps-frozen` using semantic/token comparison against the clean
   app sources.
4. Add package dependency-direction and no-DOM checks.
5. Wire all gates and every workspace into the standard TypeScript 7
   `bun run typecheck` path.
6. Deliberately perturb a constructor signature, method return type, app import,
   and package source fixture to prove the compiler/gates fail.
7. Restore the fixtures and require the complete TypeScript gate and baseline
   to return to green.

No primitive or application implementation edit begins before these gates are
working.

### 3. Refactor the existing YoreUI implementation in the current layout

The internal split happens before the package move. Moving today's DOM-heavy
`sdk/gui` directly into a no-DOM `@yore/ui` package would make the package gate
red by construction and would force a huge package-move/API-refactor hybrid.
That sequence is forbidden.

Before the first primitive slice, split the current entrypoint without changing
application code: current `js/main.ts` becomes the sole small composition root,
and its existing startup body moves verbatim to `js/start.ts`. `js/main.ts`
installs the one complete platform factory and only then dynamically imports
`./start.ts`. The later package move relocates those same two files to
`packages/desktop-dom/src/main.ts` and `start.ts`; there is never a second
entrypoint or forwarding path.

Work in small dependency-ordered slices:

1. platform-independent primitive values, identity, lifecycle, and factory;
2. private DOM backend ownership and tree/lifecycle enforcement;
3. Box/Text/Button/Input/Image internals;
4. Grid/Overlay/Scroll, lists, tables, menus, and windows;
5. Drawing/media/CodeEditor/web content/WebView;
6. removal of superseded native implementations after each replacement is
   behaviorally proven.

For every slice:

1. Change only implementation packages. Do not edit application files.
2. Keep the public API manifest byte-for-byte unchanged.
3. Run API/app-freeze gates before broader tests.
4. Run the complete TypeScript 7 workspace/application/API-contract check and
   require exit zero; a focused compile is insufficient.
5. Run lint, formatting, focused unit tests, and relevant real browser behavior.
6. Compare representative screenshots to the clean baseline.
7. Obtain reviewer approval before starting the next slice.

If a slice requires an app change or public signature change, stop immediately
and explain the incompatibility. Do not fix the caller, add a compatibility
layer, or continue to another slice.

The current-layout refactor is complete only when the frozen YoreUI API is
implemented over the neutral contracts, all DOM implementation files have a
single destination in the reviewed package ownership manifest, applications
remain byte-for-byte unchanged, and every hard gate is green. Temporary
current-layout paths do not become compatibility paths; they are the source
files that the subsequent atomic move relocates once.

### 4. Create and apply the package move

1. Add Bun workspace manifests and glob-based TypeScript configs.
2. Add the runtime import-map prefix for `@yore/` page packages.
3. Dry-run the complete ownership/import migration tool and review its report.
4. Apply the move once with `git mv` and deterministic path rewrites, including
   `js/main.ts` and `js/start.ts` to the reviewed `desktop-dom` destinations.
5. Run the tool again and require zero changes.
6. Prove application semantic source is unchanged apart from imports and
   relocation.
7. Prove every DOM-using source is now owned by an approved `-dom` package and
   no application or YoreUI source imports one.
8. Verify root and nested-preview service-worker resolution, workers,
   worklets, and hosted documents.
9. Run every hard gate, all CI gates, and the browser smoke. Stop on any red.

### 5. Simplify and verify

- Delete superseded internal implementations only after behavioral parity is
  proven.
- Delete temporary migration tools, file ledgers, and redundant boundary
  scripts.
- Keep only justified repository-wide checks: workspace ownership/layout,
  import resolution, API compatibility, app freeze, documentation coverage,
  and workflow globs.
- From a clean checkout, run frozen installation and all four CI gates.
- Browser-test startup, windows, menus, dialogs, text input, selection,
  scrolling, drawing, media, CodeEditor, WebView, persistence, workers, and
  representative applications.
- Compare representative before/after renders.
- Review the entire diff for public API drift, app semantic changes, duplicate
  implementations, forwarding paths, and native escapes.
- Merge once; do not ship a partial old/new architecture.

## Agent worklogs

The writer and reviewer record exact decisions and verification under:

`docs/superpowers/worklogs/yoreui-primitives/`

Each task owns one file. Worklogs include scope, constraints, accomplishments,
exact commands/results, rejected approaches, and unresolved risks. The lead
maintains `SUMMARY.md` but cannot use a worklog claim to override a red gate.

## Acceptance criteria

- `packages/` contains the reviewed Bun workspace structure and every tracked
  source has exactly one package owner.
- `@yore/ui` preserves the clean baseline's complete public API manifest.
- Application content diff is zero after normalizing only validated static
  import, export, type-import, and dynamic import module-specifier paths and
  exact file relocation.
- Existing applications compile unchanged against `@yore/ui`.
- The compiler-backed baseline API contract compiles against `@yore/ui` with no
  signature delta.
- Primitive and YoreUI packages contain no DOM-native types or globals.
- DOM behavior has one active private implementation owner.
- No native extraction, cast escape, forwarding module, duplicate source tree,
  or compatibility import path exists.
- Runtime remains source-only and service-worker transformed with no build
  output.
- Package dependency-direction and import-resolution checks pass.
- All four CI gates pass from a clean checkout.
- The full TypeScript 7 workspace check exits zero with every package, unchanged
  application, and production source included.
- Real browser verification and baseline screenshot comparison pass.
- The reviewer confirms the public API and app-freeze gates cannot be bypassed
  by updating their snapshots during implementation.

## Explicit non-goals

- Redesigning YoreUI's public API.
- Rewriting or modernizing applications.
- Adding facades, wrappers, adapters, bridges, aliases, compatibility overloads,
  or forwarding paths.
- Replacing application features with placeholders.
- Changing application layout or behavior to fit primitives.
- Introducing a build step or emitted runtime tree.
- Maintaining parallel pre-package and package source locations.
