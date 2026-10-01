# Correcting renderer ownership before further expansion

> **Superseded for current planning (2026-09-19).** The ownership principles and
> acceptance history below still apply, but its checkpoint descriptions predate
> the current main branch. Use the
> [2026-09-19 renderer reorientation](renderer-reorientation-20260919.md) for the
> current baseline and ordered next work.

Status: approved and in execution. Current acceptance evidence is tracked in
[renderer recovery status](renderer-recovery-status.md).
Updated 2026-09-07 after the PocketJS investigation and native-control discussion.
This supersedes the execution order in [the original plan](headless-calculator-renderer-plan.md),
not its required outcomes. It is based on the current uncommitted worktree above
`b5f13660ea176af97d057827889a18869ca19f43`.

The real calculator must continue to render and accept input without a browser.
Grid remains required. Current dependencies must be selected and pinned from
verified upstream releases/source, not inherited from v2. The reusable backend,
renderer-independent desktop, explicit domain capabilities, and native-host work
remain in scope. A corrected calculator slice is an architectural checkpoint,
not a replacement definition of completion.

**How to read the code examples:** snippets marked **existing** use current source
APIs. All other snippets are **proposed sketches**, with illustrative helper names
and abbreviated types; they are not implemented APIs or copy-and-paste patches.
They make the ownership and observable behavior reviewable before we settle the
exact signatures. The proposal extends the existing kernel/protocol; it does not
add a second widget tree, event system, or app API.

The correction now explicitly permits native controls to execute operations under
a shared semantic contract. Each operation has one execution owner: shared control
behavior or a delegated native peer. A peer is a private adapter implementation,
such as an HTML input; applications never receive it. Shared contracts specify
observable state, event order, cancellation, and lifecycle across both routes.
The first milestone remains the real browser-free calculator. Native text editing
is specified now to validate the boundary and implemented in the later toolkit
milestone; it does not become a prerequisite for the calculator checkpoint.

## What went wrong

The widget-facing boundary is useful, but it does not by itself establish correct
ownership. `WidgetRenderer` transports snapshots, patches, commands, and events;
the implementation has put some of the meanings of those operations in each
backend independently.

Inspected examples:

| Evidence | Problem | Correction |
| --- | --- | --- |
| `skia-renderer.ts`: `#press`, `#radioPeers`, `#syncRadioGroups`, slider defaults in `keySample` | Skia owns activation, selection, group exclusivity, and key-to-value rules | Shared control behavior owns these rules; renderer realizes their results |
| `SkiaTree.focus`, `#focus`, `#reconcileInput`, Tab traversal; canvas host blur handling | Semantic focus, physical focus, and rendering state are intertwined | Shared focus scopes and transitions; host reports native focus and executes focus requests |
| `#dragSlider` and `pointer` | Coordinate projection/capture mechanics and value/commit policy live together | Separate geometric interpretation from the shared control transition/commit model |
| DOM `syncNativeRadioGroup` and renderer `checked-state` events; kernel `#initialCheckedStates` | Native normalization requires special reconciliation; group scope differs between DOM and Skia | Explicit shared group scope and transactional native reconciliation, including mount rollback |
| `scene-layout.ts`, `widget-defaults.ts`, DOM recipe stylesheet, control-default modules | Some defaults are shared; others are still selected or interpreted independently | Complete one style/default contract and classify legitimate renderer realizations |
| Skia `#frame`, `sdk/system/windows/mount.ts`, canvas host | Partial window state exists in the backend while desktop mounting remains concrete | Shared/program window policy with a separate realization adapter |
| Browser fixtures compared to Chromium pixels and event sequences | Useful compatibility evidence was treated as architectural proof | Shared behavioral specifications plus independent adapter and visual checks |

The approximately 4,000 lines in the core Skia/layout/canvas-host implementation
are not inherently excessive. Painting, text shaping, layout integration, resource
lifetime, and native input adaptation require backend code. Moving code merely to
reduce that number would not fix the architecture.

Existing tests establish useful behavior, not full toolkit or desktop completion.
The append-only [progress log](renderer-implementation-progress.md) remains historical
evidence; it must not serve as the completion checklist.

For example, the current Skia `#press` method effectively does this (**existing
behavior, abbreviated**, see [the implementation](../sdk/platform/renderer/skia-renderer.ts)):

```ts
// Inside the renderer: it decides what activation means.
const previous = node.state.control.checked ?? false;
tree.scene.apply([
  { type: "control", id, changes: { checked: !previous } },
]);
const response = tree.events({ type: "press", /* target/input fields */ });
// Then the renderer either rolls back checked or emits change.
// Radio activation also finds and unchecks peers here.
```

The correction is not just to move this method into a file called `shared.ts` and
call it from both renderers. Shared control behavior owns this custom activation
transition; a renderer scene projects its result. Native delegation has a separate,
explicit execution contract, shown below.

## Target ownership and seams

Keep the public semantic widget API, retained kernel, and renderer protocol.
Do not replace them with a public canvas drawing facade or rebuild the app layer.

```text
Applications and desktop policy
             |
Shared UI runtime
  widget state, control transitions, event/default-action order,
  focus/group scopes, semantic lifecycle, theme/recipe meaning
             |
  typed rendering commands/state  <-->  typed input observations/intents
             |
  DOM adapter                     Raster realization
  native controls                 scene/layout/hit geometry
  DOM/CSS realization             Yoga + Skia painting/resources
             |                           |
  Browser host                    CPU / browser canvas / native host
```

| Responsibility | Authoritative owner | Permitted adapter responsibility |
| --- | --- | --- |
| Committed values, range constraints, checked/selected state, accessibility values | Shared widget/control contract/model | Realize accepted state; report native provisional/committed state at defined stages |
| Activation, repeat behavior, input/change commits, cancellation | Shared semantic contract/dispatcher; one declared executor per operation | Delegate compatible operations to a native peer and report results; otherwise use shared behavior |
| Text editing, selection, composition, undo | Shared editing contract; native peer or shared editor executes the active session's operations | Own native editing/IME mechanics and report coherent editing state; preserve composition during synchronization |
| Tab order, radio membership, modal focus constraints, focus restoration | Shared focus/group scopes, with desktop membership supplied by policy | Discover physical focus loss; execute native focus requests; report failure |
| Pointer coordinates, transforms, clipping, hit testing, native capture | Renderer/host geometry and input adapter | Return semantic target/part and geometry; execute capture/release effects |
| Drag start/update/end meaning and value conversion rules | Shared control contract; shared behavior for custom controls | Map geometry for shared behavior, or report phases/values from an explicitly delegated native range |
| Layout/styling semantics, defaults, refinements, theme roles | Shared contracts/default definitions | CSS projection or Yoga realization; Skia paints widget-specific chrome |
| Font shaping, actual measurements, GPU/CPU painting, image decoding | Backend | Own vendor objects, caches, surfaces, and disposal |
| Clock, input devices, assets, presentation, viewport/DPR | Host | Browser/OS adaptation and input-method services; cross-widget selection/window policy stays above |
| Close permission, modality, activation order, desktop membership, docking | Program/shared window policy | Frame hit regions, geometry application, animation, and native effects |

The boundary for correctness is shared UI policy versus implementation adapters.
It is not simply DOM versus everything called “canvas.” Pure raster geometry may
be reusable below the widget boundary without becoming public toolkit API.
Widget-specific painting and native-peer integration remain legitimate. Custom
activation, selection, and navigation algorithms belong in shared control behavior;
adapters must not acquire independently evolving copies. Calling a native control
under its declared contract is not such a copy.

Implement shared runtime behavior under `sdk/gui/` (small control/focus modules,
not another large kernel method). Keep closed cross-boundary types in the neutral
contract layer. Platform implementations receive callbacks/contracts; they must
not import the GUI runtime to get shared behavior. Move existing numeric behavior
out of renderer-named modules when its consumers become exclusively shared UI.
Shared visual data may remain below GUI when both adapters legitimately need it.

The current platform-layering guide explicitly places some focus/capture/drag
mechanics below the renderer boundary. Update it with this policy/mechanics
distinction as part of the approved migration; do not silently contradict it.

### What stays in the app, and what crosses the seam

The app still constructs semantic widgets (**existing API shape**):

```ts
const equals = new Button("=").onPress(() => engine.equals());
// The calculator continues to use its existing Grid and mountCalc(window).
// Neither Button nor the calculator receives a CanvasKit surface or DOM node.
```

The current renderer interface already has the right direction (**existing**, from
[renderer/types.ts](../sdk/platform/renderer/types.ts)):

```ts
interface WidgetRenderer<TTarget, TTree> {
  mount(root: RenderSnapshot, target: TTarget, events: WidgetEventSink): TTree;
  apply(tree: TTree, patches: readonly RenderPatch[]): void;
  command(tree: TTree, command: RenderCommand): RenderResult;
  whenReady?(tree: TTree, id: WidgetId): Promise<void>;
  unmount(tree: TTree): void;
}
```

Extend its closed input/effect types as necessary. Shared code is connected by
the kernel's callback, rather than imported by the platform adapter:

```ts
// sdk/gui/: sketch of the existing mount wiring after the correction.
const tree = renderer.mount(snapshot, target, (input) => runtime.receive(input));
// runtime owns transitions and writes the kernel's authoritative widget state.
// The kernel's existing patch queue projects resulting changes:
renderer.apply(tree, patches);

// sdk/platform/renderer/: legitimate realization of those patches.
// DOM adapter:
nativeCheckbox.checked = patch.changes.checked;
// Skia adapter:
scene.apply([patch]);
// Its painter may choose a checkbox glyph from projected checked state.
// Neither adapter chooses which radio peers to uncheck here.
```

`runtime` denotes small behavior modules coordinated by the existing kernel,
not a new public facade. Native handles remain inside the relevant adapter;
the shared input below contains only identities, values, and semantic facts.

## Native DOM controls: one committed transition

Retain native buttons, checks, ranges, and editors where appropriate. Do not
reimplement browser text editing or IME just to make the DOM path resemble Skia.
This is the established native-peer pattern: SWT exposes a portable widget API
implemented with native controls where possible. A custom-rendered editor can
instead integrate platform input methods through composition/commit events, as
Qt does. These are useful architectural precedents, not specifications to copy
wholesale. [SWT architecture](https://help.eclipse.org/latest/topic/org.eclipse.platform.doc.isv/guide/swt.htm),
[Qt input-method events](https://doc.qt.io/qt-6/qinputmethodevent.html).

The shared runtime must support two typed routes:

1. **An action proposal:** an adapter reports an activation, navigation, or drag
   intent before toolkit state changes. Shared behavior decides the transition,
   cancellation, state effects, and semantic notifications.
2. **An observed native transition:** a native control reports an operation the
   platform performed. Shared behavior validates and adopts that state, updates
   dependent state, and publishes the agreed semantic notifications. It does not
   perform the operation a second time.

For each control, explicitly choose which actions use which route. This is a
control contract, not a runtime switch on a renderer name. Where native default
actions can be cancelled, cancel at the appropriate native event stage. Where
they cannot safely be vetoed after the fact (especially composition/editing), the
contract must expose the correct stage instead of pretending rollback is free.

Record the choice per operation in the control's adapter contract. The default
for existing DOM controls is to preserve compatible native behavior. Use shared
execution where native behavior cannot meet the toolkit contract, suppressing the
corresponding native default. Do not centralize native editing merely to maximize
the amount of code in `sdk/gui/`.

| Operation | DOM implementation | Raster implementation | Common guarantee |
| --- | --- | --- | --- |
| Button keyboard activation | Native default when compatible; report resulting activation | Shared key/press behavior | One press; consumed application shortcut prevents default activation |
| Checkbox toggle | Native toggle with defined provisional/cancel/commit phases | Shared check behavior | Coherent checked state and promised notifications once |
| Radio selection | Native selection reconciled to explicit semantic group scope | Shared group behavior | Same scope membership/exclusivity; no fabricated peer change |
| Slider drag | Native range reports value and commit phases | Shared drag behavior receives raster geometry | Same range/value contract and documented commit/cancel semantics |
| Text editing | Native editor owns editing session mechanics | Shared editor plus host input-method service | Typed text/selection/composition state; explicit undo and replacement semantics |

Delegation is allowed only where conformance tests establish those guarantees.
A native limitation must become an explicit capability/deviation or a deliberate
alternative implementation; it must not silently change the app-facing contract.

Define a closed transaction protocol covering cause, affected identities, proposed
or observed values, cancellation stage, and resulting effects. Include internal
operation/revision identity where needed to suppress patch echoes and stale events.
Do not add a generic property bag, native event payload, or arbitrary command hook.

### Concrete example: a proposal versus an observation

An excerpt of the proposed closed input union could look like this:

```ts
type CheckInput =
  | {
      type: "propose-check-activation";
      id: WidgetId;
      operation: OperationId;
      cause: "pointer" | "keyboard" | "programmatic-activation";
      stage: "before-default";
    }
  | {
      type: "observe-check-commit";
      id: WidgetId;
      operation: OperationId;
      cause: "pointer" | "keyboard" | "assistive-activation";
      stage: "committed";
      checked: boolean;
    };

// Shared check behavior, abbreviated:
const nextChecked = input.type === "propose-check-activation"
  ? !model.checked(input.id)
  : input.checked; // Adopt the observed value. Do not toggle again.
```

The complete contract also identifies the mounted lifetime and transaction
revision, carries the existing input details needed by public handlers, and
distinguishes each control's events. `OperationId` correlates phases of one
interaction; it is not an excuse to discard all later events with the same ID.
A slider drag, for example, legitimately has many updates followed by one commit.

For a native checkbox, the DOM bridge correlates its cancellable click/default
stage with the subsequent committed change. At the committed stage:

```ts
// DOM adapter only. The preceding click bridge handles press/cancellation.
nativeCheckbox.addEventListener("change", () => {
  sink({
    type: "observe-check-commit",
    id,
    operation: nativeActivation.operation,
    cause: nativeActivation.cause,
    stage: "committed",
    checked: nativeCheckbox.checked,
  });
});

// Applying a toolkit update is projection, not a user action.
nativeCheckbox.checked = committedChecked;
// Do not synthesize click, input, or change in response to that assignment.
```

This snippet is only the commit half of the bridge: native checkbox click can
expose provisional checked state and cancellation can restore it. The preceding
phase must reconcile that provisional state at the specified callback stage.
The contract tests must cover that sequence, including cancellation and reentrant
updates; simply adding a `change` listener is insufficient.

For native editing, the equivalent distinction is a cancellable `beforeinput`
proposal where supported versus an `input` observation after editing. Composition
state, selection, and edits must have explicit typed observations. A committed
edit does not acquire a fictitious `preventDefault()` rollback facility.

### Text editing: a native session with semantic state

For a DOM text field, the native peer can own the current selection, composition,
and undo mechanics during the editing session. The toolkit retains the last
accepted semantic state and routes application commands through that session.
It must not run a second edit algorithm against each native notification.

```ts
// Proposed contract excerpt, not a replacement for the full editor API.
type TextRange = { start: number; end: number }; // UTF-16 offsets, documented.
type EditingState = {
  text: string;
  selection: { anchor: number; focus: number };
  composing: TextRange | null;
};
type EditingObservation = {
  type: "editing-state-observed";
  session: EditingSessionId; // Includes the mounted lifetime; never reused.
  sequence: number;
  state: EditingState;
};

// DOM peer: translate actual native input/selection/composition notifications.
sink({
  type: "editing-state-observed",
  session,
  sequence: ++sequence,
  state: readNativeEditingState(),
});

// Shared session coordinator: adopt a coherent observation once.
if (!sessions.isCurrent(input.session, input.sequence)) return;
sessions.adopt(input);
publishEditingNotifications(input);
// Do not immediately assign input.state.text back to the native field.
```

The bridge serializes commands and observations. Application replacements use
typed commands with session/revision identity and acknowledgment; they are not
unconditional writes of an old snapshot. Echoes from applying a command are
correlated to that command and do not become a second user edit. Specify whether
a replacement ends, defers until, or otherwise interacts with composition, and
whether it joins or resets undo history. Do not silently choose those policies
inside the DOM adapter.

For canvas, the shared editor can receive typed preedit/commit/replacement input
from a host input-method service and report caret geometry back to position the
candidate UI. The service and any helper native input remain private. A browser
canvas host still needs browser input-method integration; a native host needs the
corresponding OS integration. Neither is required to generate the calculator PNG.

Later text-entry acceptance includes composition updates/commit/cancel, selection
direction, undo/redo, application updates during composition, focus transfer, and
disposal with pending native notifications. Test actual input-method integration
on available hosts and explicitly report unavailable IME checks.

Required invariants:

- One logical action commits once and emits each promised notification once.
- Programmatic state projection does not masquerade as user input.
- State and accessibility semantics are coherent at the documented callback stage.
- Reentrant callbacks may update, detach, or dispose widgets without stale commits.
- Radio peer reconciliation does not manufacture peer change events.
- Group membership and focus order use explicit semantic scopes and tree order.
  Matching radio names in unrelated scopes must not couple; roots intentionally
  sharing a scope must work. DOM form/root boundaries must be mapped explicitly,
  with incompatible existing callers identified before changing their behavior.
- Mount failure cannot commit initial normalization to the failed root or peers
  in an already mounted root. Native side effects are rolled back as well.
- Focus and capture effects report loss/failure; the shared model cannot assume
  a host request succeeded. Lifecycle cancellation is idempotent.

Native measurements are evidence for adapter compatibility, not automatic toolkit
semantics. Record browser-specific quirks, such as the range track-border offset,
in the adapter contract. Do not make every future host inherit an undocumented
Chromium accident. Preserve observed behavior during the migration unless a
specific, reviewed contract change intentionally replaces it.

## Corrective sequence

Each step is a reviewable change with a deletion target and an exit test. No new
control coverage is added until steps 0–4 pass.

### 0. Account for and preserve the current work

- Create a recoverable local checkpoint of the current changes, including
  untracked sources and vendor artifacts; preserve unrelated user changes.
- Inventory the complete diff into keep, extract, replace, and remove categories.
  Include app/window-body migrations, build/gate changes, vendor patches, and
  incidental fixes—not only files prefixed `skia`.
- Keep the verified CanvasKit/Yoga/font assets, layout/text/paint adapters, real
  calculator harness, and useful fixtures unless inspection finds a defect.
  Extract misplaced policy; remove duplicate implementations after replacement.
- Produce a current ownership inventory for every production method in
  `SkiaWidgetRenderer`, relevant DOM event adapters, kernel dispatch, and host
  focus/input code. Classify mixed methods for splitting.
- Establish baseline artifacts and test commands against the exact checkpoint.
  Re-run the real headless calculator and browser comparison; label historical
  logs as historical. Inventory unavailable checks and accepted differences.

Exit: an accounted-for diff, a reproducible calculator baseline, and an ownership
table with no unclassified policy. No blanket reset or blind salvage of v2.

Example of the ownership inventory this step produces:

```text
Current code                         Decision   Resulting owner
Skia #hit / inverse transforms       keep       raster geometry
Skia #press activation rules         extract    GUI control behavior
Skia #syncRadioGroups                replace    GUI group transaction
Skia slider value/commit branches    extract    GUI slider behavior
Skia slider track coordinate mapping keep       raster geometry
CanvasKit paint/font/image lifetime  keep       Skia adapter
old checked-state mount buffer       remove*    general mount transaction

* Only after its replacement passes mount-failure and cross-root tests.
```

Use the actual browser-free harness for the baseline (**existing commands**):

```sh
bun run render:calc -- --scenario arithmetic --out /tmp/calc-before-arithmetic
bun run render:calc -- --scenario keyboard --out /tmp/calc-before-keyboard
```

Record the checkpoint identity, dependency pins, scenario results, and inspected
images alongside that inventory. These commands are examples of baseline checks,
not a replacement for the existing operations/frame and browser coverage.

### 1. Specify and enforce the interaction boundary

- Add the shared transition/observation contracts and lifecycle rules above.
- Declare the execution owner for each operation: shared behavior or native peer.
  Specify the text-session contract without implementing the full editor here.
- Specify event/default-action ordering for mouse, keyboard, programmatic
  activation, native observations, cancellation, and reentrant callbacks.
- Define focus/group scope ownership before moving radio algorithms. Add a
  two-root fixture; do not canonize current Skia per-tree grouping by accident.
- Add shared test drivers for proposals and native observations. Keep the
  recording renderer passive: it records effects and supplies scripted adapter
  results rather than becoming a third implementation of control behavior.
- Add import/dependency enforcement and tests that verify the gate fails for a
  deliberately forbidden dependency and a failed/missing compiler.
- Update the architecture guide with the approved ownership table and review rule.

Exit: small, browser-free contracts and executable behavioral examples. The types
must support both DOM-native observation and raster intent without duplicate work.

For example, the shared test harness should be able to feed either route into
the same real behavior implementation. Helpers below are proposed test APIs:

```ts
for (const route of ["proposal", "native-observation"] as const) {
  const h = createControlHarness({ checked: false, renderer: new RecordingRenderer() });
  h.activateCheckbox(route); // Observation driver reports checked: true.
  expect(h.checked()).toBe(true);
  expect(h.semanticEvents("change")).toHaveLength(1);
  expect(h.checkedSeenByChangeHandlers()).toEqual([true]);
  expect(h.accessibilityChecked()).toBe(true);
}

const h = createControlHarness({ checked: false, renderer: new RecordingRenderer() });
h.setChecked(true); // A programmatic setter, not programmatic activation.
expect(h.checked()).toBe(true);
expect(h.semanticEvents("change")).toEqual([]);
```

The driver supplies normalized input or scripted effect acknowledgments. It must
not implement toggling, radio exclusivity, or keyboard defaults itself. Otherwise
the tests would be proving another duplicate implementation.

### 2. Prove the architecture with Button and the real calculator

- Move custom Button activation and Space/Enter algorithms out of Skia into the
  shared runtime. Specify cancellation/event ordering for both shared execution
  and delegated native activation. Keep hit testing and paint in the backend.
- Adapt DOM native activation and raster intents to the same behavior contract.
- Make focus order/eligibility shared for this slice; native focus is an effect
  and observation, not an independent source of toolkit policy.
- Delete the corresponding Skia `#press`/key-default policy and obsolete DOM/kernel
  workaround paths. Do not retain a fallback that still executes the old policy.
- Test disabled and hidden states, outside release, repeated keys, consumed keys,
  disposal in callbacks, focus loss, and calculator Enter-to-equals precedence.

Exit: the real calculator passes through recording, DOM, headless Skia, and live
canvas routes. Each action has one executor and produces one semantic activation;
native delegation and shared execution satisfy the same contract. Review this
architecture before migrating more controls.

### Button: one activation path, with native defaults negotiated explicitly

The shared dispatcher processes the public key event before a default action.
For a custom-rendered Button, shared behavior then chooses whether a key sequence
requests activation. A delegated native Button awaits its native activation:

```ts
// sdk/gui/: proposed flow; helpers use the existing dispatch and lifecycle state.
const response = dispatchKey(input);
if (preventsDefault(response) || !isStillEligible(input.id)) return;
if (executionOwner(input.id, "key-activation") === "native-peer") {
  return allowNativeDefault(); // Later native click enters press dispatch once.
}

const action = buttonBehavior.key(interactionState, input);
// For Space: arm on down, activate on eligible up; repeat must not re-arm.
// Enter behavior and cancellation stages follow the approved compatibility trace.
if (action.type === "activate") dispatchPressOnce(action);
```

Raster pointer input takes the same shared route: the adapter supplies hit target and
part; shared behavior tracks press/release eligibility, then requests activation.
The Skia adapter retains hit testing and pressed-state painting, and loses its
independent key/press default algorithms.

DOM declares which defaults it delegates. Preserve native Button keyboard behavior
where compatible, and suppress it when application cancellation or a chosen
shared implementation owns the operation. The bridge is:

```ts
// DOM adapter: translate; shared code decides whether to own this default.
const reply = sink(normalizeButtonKey(event, id));
if (reply.nativeDefault === "suppress") event.preventDefault();
// If shared behavior already activated, do not call nativeButton.click().
// An ordinary native click (including assistive activation) instead enters
// the activation-proposal route. Correlate any paired native events.
```

The final reply type must keep native-default disposition separate from public
event propagation; `stop-propagation` alone does not mean `prevent-default`.
If the DOM bridge leaves a native default enabled, it must await the corresponding
native activation rather than also activate from the key event.

Cancellation and disposal need executable examples too (proposed test helpers):

```ts
const cancelled = buttonHarness();
cancelled.onKey(() => ({ type: "prevent-default" }));
cancelled.keyDown("Space");
cancelled.keyUp("Space");
expect(cancelled.pressCount()).toBe(0);

const disposed = buttonHarness();
disposed.onPress(() => disposed.button.dispose());
disposed.activate();
expect(disposed.pressCount()).toBe(1);
expect(disposed.effectsTargetingDisposedWidgets()).toEqual([]);
```

The dispatcher must recheck lifetime/eligibility after user callbacks and discard
stale default actions. Native effects already in flight are reconciled through
their request/lifetime identities; these tests do not assume native work can be
undone just by deleting a widget from the shared tree.

The calculator remains the first end-to-end checkpoint (**existing construction**):

```ts
const root = new Window({ frame: CALC_FRAME_OPTIONS });
environment.mount(root); // DOM or CPU/Skia environment chosen by the host.
const engine = new Engine();
mountCalc(root, engine); // Same production view, Grid, and handlers.
```

Add a shared regression for its keyboard precedence, then exercise the real
adapters with the same scenario (proposed test helper):

```ts
h.focusDigitButton("7");
h.typeCalculatorExpression("2+3");
h.key("Enter");
expect(engine.display.get()).toBe("5");
expect(h.pressCountForDigit("7")).toBe(0);
// The calculator's consumed Enter must not also activate the focused digit.
```

Completion requires the actual browser-free PNG and input scenarios as well as
these shared tests. A recording renderer cannot prove that Grid laid out or that
Skia painted the calculator correctly.

### 3. Migrate existing checks and radio groups

- Centralize checked state, exclusivity, group traversal, and peer notification
  rules. DOM reports native changes through the observation path.
- Replace Skia group algorithms and the special mount-time checked-state bridge
  with the agreed transaction/reconciliation mechanism, retaining a narrowly
  typed observation only if the contract actually requires it.
- Cover two roots in one scope, separate scopes with equal names, reparenting,
  changing group names, initial multiple-checked inputs, disabled/hidden peers,
  and failure during mount.

Exit: no independent group-selection algorithm in a backend, no transient
kernel/native disagreement surviving a commit, and matching semantic traces.

### Radio: explicit scope, one group transaction

Two independently mounted roots can intentionally share a semantic group scope;
equal group names in separate scopes must remain independent:

```ts
// Proposed mounting options, not new public Radio APIs.
const scope = createInteractionScope();
mount(rootA, { scope });
mount(rootB, { scope });
mount(rootC, { scope: createInteractionScope() });
// Radio A, B, and C all have the existing control.group value "quality".

runtime.receive(activateRadio(radioB));
expect(checked([radioA, radioB, radioC])).toEqual([false, true, true]);
expect(changeTargets()).toEqual([radioB]); // No peer change notification.
```

Internally, the shared group transaction finds members by `(scope, group)`,
resolves the next checked states, and updates state/accessibility together before
publishing the selected control's change. DOM and Skia receive all affected
patches. Native radio observations enter that same transaction with the observed
selection; they do not trigger a second activation.

The DOM adapter must map native `name`/form/root grouping to this scope. It cannot
assume that identical DOM names already implement it: separate semantic scopes
need isolation, and shared scopes across native roots require explicit projection
of peer updates. If native activation changed peers provisionally, report the
affected native states as part of the transaction rather than silently accepting
an incompatible native group.

Mount rollback needs a concrete failure test, including an already mounted peer:

```ts
const before = h.snapshotSharedAndNativeState();
h.failNextMountAfterNativeRadioNormalization();
expect(() => h.mountSecondRootInSharedScope()).toThrow();
expect(h.snapshotSharedAndNativeState()).toEqual(before);
expect(h.semanticEvents("change")).toEqual([]);
```

### 4. Migrate slider, focus/capture lifecycle, and existing value models

- Split `#dragSlider` into renderer geometry and shared begin/update/commit/cancel
  behavior. Share key-to-value rules and range normalization.
- Move custom-control semantic focus/interaction state out of `SkiaTree`; leave
  projection/cache state needed for realization. Native peers may retain their
  private interaction state under the declared contract. Route browser
  focus/capture notifications through the shared lifecycle.
- Classify scrolling separately: geometry, native scrolling, and scroll effect
  execution remain backend mechanics; focus reveal and control navigation policy
  are shared. Preserve transformed/clipped input behavior.
- Audit Progress and other recently normalized widgets for one authoritative
  value model and coherent accessibility semantics. Remove stale private mirrors.
- Verify native and raster cancellation timing explicitly; prior unverified
  touch/capture behavior must not become the shared specification by copying code.

Exit: shared contracts and custom-control policies can be exercised without a DOM,
Yoga, or CanvasKit instance; native delegation is verified with real controls.
Both real adapters pass their contracts. Duplicated backend policy is deleted.

### Slider: geometry below the seam, value and commit rules above it

The raster adapter may know the thumb's bounds, inverse transform, clipping,
track direction, and the pointer's position along the usable track. It reports
that information without choosing a value:

```ts
// Raster geometry adapter, sketch of an update sample.
sink({
  type: "slider-drag-sample",
  id,
  pointer: pointerId,
  phase: "update",
  position: track.positionAt(inverseTransform.map(pointer)),
  // position is a normalized fraction in the contracted track geometry.
});

// sdk/gui/: shared slider behavior.
const value = normalizeRangeValue(
  range.min + clamp(input.position, 0, 1) * (range.max - range.min),
  range,
);
updateDragValue(value); // Commit state/ARIA; emit input only on a value change.
// begin/end/cancel also live here; end emits change once if required.
```

Thumb hit versus track hit is another typed geometric fact. Shared behavior
decides whether a down immediately changes value, how dragging begins, and when
to request capture. The adapter executes native capture and reports success or
loss. Browser-specific track offsets stay in the documented geometry mapping.

Native ranges can instead report observed values from `input` and the final
`change`; shared behavior adopts those phases without recomputing the native
pointer position. Keyboard range defaults are owned once, using the same explicit
native-default negotiation as Button.

```ts
const h = sliderHarness({ min: 0, max: 100, step: 10, value: 20 });
h.beginTrackDrag(0.25);
h.moveDrag(0.64);
h.endDrag();
expect(h.value()).toBe(60);
expect(h.events()).toEqual(["input:30", "input:60", "change:60"]);
expect(h.accessibilityValue()).toBe(60);
```

Cancellation is a separate specification: choose and test whether each reason
preserves or restores the last value and which notification follows. Do not infer
it from the normal end-of-drag example, especially for native touch/capture loss.

### Focus: shared choice, host request, confirmed result

Shared code chooses the next eligible widget in the active scope. Requesting
physical focus is an effect, whose success is not assumed:

```ts
// Shared focus controller, proposed protocol sketch.
const next = focusScope.next(current, direction);
const request = focus.beginRequest(next); // Pending; not confirmed focus.
emitEffect({ type: "request-focus", request: request.id, id: next });

// Host/renderer bridge replies after the request:
sink({ type: "focus-result", request: request.id, id: next, applied: false });
// Shared controller rejects the pending transition; no false focus event.

// Physical focus loss is an observation, not a direct SkiaTree mutation:
sink({ type: "host-focus-lost", mount: mountId });
// Shared controller clears active focus/armed gestures and projects that state.
```

Late results must match both request identity and mounted lifetime; a result for
a disposed widget cannot restore focus. Restoration candidates and current active
focus are distinct shared state. The DOM bridge also reports external native focus
moves; the canvas host reports focus on the surface, while the shared controller
tracks the logical widget within it. Painters may cache the committed focus ID
and focus-visible flag, but may not select the next widget.

### 5. Reconcile styles, layout, window state, and resource ownership

- Complete the default/recipe inventory. Separate shared meaning and precedence
  from CSS/Yoga/Skia implementation. Avoid two independently maintained recipes.
- Inventory animation ownership: shared states/timing preferences and scheduling
  contracts versus renderer interpolation/presentation. Test cancellation and
  reduced motion before adding more effects.
- Split Skia frame state from semantic window policy. Review the existing
  single-window policy and desktop mounting seams before adding canvas desktop
  behavior to the renderer.
- Preserve required grid behavior and current layout conformance. Keep vendor
  objects in adapters, with explicit lifetimes and no opaque leaks into widgets.

Exit: every remaining backend control/window branch is classified as legitimate
realization or removed policy. Calculator and existing visual coverage remain
green. This is the architectural recovery checkpoint, not full plan completion.

### Shared defaults and window policy, concrete rendering

One semantic recipe can supply both projections (illustrative recipe fields):

```ts
// Neutral recipe data: resolved values, not CSS text or Skia objects.
const recipe = resolveButtonRecipe(theme, { disabled, pressed, focusVisible });

// DOM adapter realizes those values using its CSS mapping.
applyButtonCss(element, recipe);
// Skia painter realizes them using actual measured geometry.
paintButton(canvas, bounds, recipe);
```

The same principle applies to Grid: apps describe typed rows, columns, gaps, and
spans; DOM realizes them as CSS grid and the raster layout adapter realizes them
through the pinned layout engine. Shared code does not inspect Yoga nodes or
parse computed CSS to discover what layout an app intended. Conformance tests
must retain span, intrinsic sizing, gap, and overflow coverage.

For window frames, hitting the close affordance reports an intent:

```ts
// Frame adapter reports the hit; it does not decide that the window may close.
sink({ type: "window-close-request", id: windowId });

// Program/shared window policy; public close contract remains authoritative.
await windowPolicy.requestClose(windowId);
// Policy may consult unsaved work and revalidate lifetime after awaiting.
// Only an accepted close removes/disposes the shared window.
```

CanvasKit paints, images, fonts, and surfaces remain concrete adapter resources
with explicit disposal. None becomes an `unknown` field on a public widget merely
to conceal a vendor type from the compiler.

## Lessons incorporated from PocketJS

The read-only investigation used upstream commit
[`fbd3a5d4ea4ec795687244f6f97f34dbf2806520`](https://github.com/pocket-stack/pocketjs/commit/fbd3a5d4ea4ec795687244f6f97f34dbf2806520).
Its browser host uses the raster core through WASM/canvas. It is useful evidence
for shared input and host design, but does not establish a native-control/raster
interoperability contract. Keep our semantic widget seam and native delegation
design; do not adopt its low-level node/property API or synthetic DOM facade.
[Browser host](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/hosts/web/engine.js),
[DOM compatibility layer](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/framework/src/vue-vapor-dom.ts).

Incorporate three concrete practices:

1. **Shared activation for custom controls; passive drawing.** Preserve the
   correction's ownership split. A separate public draw-list API is unnecessary.
   [Shared touch activation](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/framework/src/touch-activation.ts#L21-L56).
2. **Explicit host capability admission.** Define required capabilities and
   optional enhancements in terms of observable guarantees. Check requirements
   before mounting dependent UI; test supported and unsupported host combinations.
   This supplements the completion matrix and later capability migration.
   [Capability registry](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/contracts/spec/platforms.ts).
3. **Deterministic sequencing and stale-lifetime tests.** Use our existing injected
   scheduler to control input, asynchronous delivery, focus results, and disposal.
   Test old completions after remount and resource slot reuse. A virtual clock
   alone does not control external completion order.
   [Frame ordering](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/framework/src/index.ts#L265-L290),
   [resource reuse tests](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/engine/core/src/tests.rs#L2633-L2664).

The investigation reproduced a module-level effect-reset issue: an old result
could reach a new callback after operation IDs were reset. This is evidence for
the regression below, not a claim about deployed applications. Fresh runtime
instances may avoid that sequence. [Effect lifecycle](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/framework/src/effects.ts#L79-L132).

```ts
// Proposed regression: identity includes lifetime, even if a local ID is reused.
const oldMount = h.mount();
const oldResult = h.deferFocusResult(oldMount);
h.unmount(oldMount);
const newMount = h.mountReusingLocalIds();
const before = h.snapshot(newMount);
oldResult.deliver({ applied: true });
expect(h.snapshot(newMount)).toEqual(before);
expect(h.focusEvents(newMount)).toEqual([]);
```

PocketJS's inspected UI core enables Taffy flexbox and omits grid. It does not
replace our required grid solution or justify a dependency change. Continue to
verify current upstream versions and preserve exact CanvasKit/Yoga provenance
when dependency work resumes. [Layout dependency features](https://github.com/pocket-stack/pocketjs/blob/fbd3a5d4ea4ec795687244f6f97f34dbf2806520/engine/core/Cargo.toml#L16-L24).

Evidence limits: 46 selected upstream clock/platform-contract tests passed, as did
generated contract/export/style-codec checks. Rust resource tests, gesture suites,
WASM pixel goldens, and native-host journeys were not executed in the investigation.
Those upstream results do not establish any of our milestone acceptance criteria.

## Resume the original outcomes after recovery

### Current bounded checkpoint (2026-09-08)

The reviewed Step 6 batch accepts these bounded corrections: initial Window
geometry, generic passive presentation facts, leaf flex text allocation with a
separate ink clip, definite calculated Grid tracks, native Skia resource cleanup,
and the CPU policy fixture corrections for fractional raster coordinates,
inactive frame opacity, and hover preserving restoration. The frozen checkpoint
evidence is
`/private/tmp/renderer-step6-reviewed-batch-20260908/EVIDENCE.md`. Its final gates
were 3,253 tests passing with 30,305 assertions across 472 files, plus clean
typecheck, lint, format, git diff, and retained browser aggregate runs.

The separately reviewed Grid auto-fill admission slice requires own-present
`autoColumnsMin` and `autoFillColumnWidth` values to be finite and greater than
zero before shared state or patch-queue mutation. Explicit `undefined` still
clears either mode and omission retains the accepted value. DOM and Skia also
defensively preflight direct patch values, including inherited values, and
recursively inspect inserted snapshot subtrees before a batch mutation. Focused
tests passed 87 tests with 635 assertions; the real DOM probe verified unchanged
inline serialized layout state and attachment count after rejected direct
batches and successful recovery. Evidence is in
`/private/tmp/renderer-step6-grid-autofill-admission-20260908/`; parent acceptance
is recorded in `/private/tmp/renderer-step6-parent-autofill-20260908.log`. This
does not establish intrinsic calculated tracks, subgrid, arbitrary repeat or
auto-fit syntax, or Window body sizing semantics.

The bounded WindowBody viewport correction is accepted. Each renderer keeps one
private host around the authored body without adding a semantic identity or
public native handle. Body sizing commits only frame-root width/height, public
body measurement reports the host, and authored body layout, paint, transforms,
and children remain on the inner node. Direct-frame clipping, hit testing,
collapse, replacement, disposal, content-box roots, 1x1 sizing, and failure
rollback have focused Skia consumer regressions. The native sizing matrix
separately establishes direct-body host and authored-inner geometry, and the DOM
projection was inspected through the production renderer. Full validation
passes 3,262 tests
with 30,482 assertions plus lint, format, typecheck, and the browser aggregate;
all 28 Calculator PNGs remain byte-identical to the accepted baseline. Frozen
evidence is in `/private/tmp/renderer-window-viewport-final-20260908/`, with
independent parent acceptance in
`/private/tmp/renderer-step6-parent-viewport-grid-final-20260908/EVIDENCE.md`.

The bounded WindowBody scroll correction is also accepted. Authored inner
content now owns DOM scroll-to/end commands, offsets, extents, and observations;
the outer remains the frame viewport and the target of public measurement and
body `scrollIntoView`. Same-frame body replacement, detach/disposal, one real
native scroll observation, ordinary and nested ScrollView behavior, and paired
Skia authored scrolling are covered. Parent validation passes 3,266 tests with
30,787 assertions, all four gates, and the browser aggregate. Evidence is in
`/private/tmp/renderer-window-body-scroll-final-20260908/` and
`/private/tmp/renderer-step6-parent-scroll-shaping-final-20260908/EVIDENCE.md`.
The bounded Wayland body-size correction is accepted. Buffer-driven sizing uses
a boolean private host operation for the exact mounted semantic Window;
compositor dedup retains accepted identity and size and rejects stale, failed,
destroyed, replaced, maximized, resizing, and synchronous nested transactions.
The obsolete native handle sizing hook and frame retry are deleted. Two exact
mounted DOM body sizes are verified immediately and after layout. This is shell
chrome/WindowBody evidence, not guest-buffer, interaction, native-host, or wider
Wayland conformance. Parent validation passes 3,288 tests with 31,344 assertions
across 477 files and all gates. Evidence is in
`/private/tmp/renderer-wayland-body-size-candidate-20260913/EVIDENCE.md`.
The private WindowHandle bridge remains separate migration debt.

Active paper-frame presentation parity remains open.

The bounded paper visibility/structure slice is accepted. Generic derived part
presentation, consumed by semantic eligibility and both realizers, removes the
inactive paper titlebar from layout, restricts resize pointer hit presentation,
and omits collapse at construction. Body focus survives deactivation while
title focus is retired, authored no-pointer state is preserved, failed DOM
geometry projection rolls back, and `setPaperColor` remains data-only. The
combined tree passes 3,293 tests with 31,377 assertions and all gates; three
later focus assertions pass in the final 45-test/206-assertion focused run.
Evidence and its synthetic predecessor/different-note/predecessor-probe limits
are in `/private/tmp/renderer-paper-presentation-candidate-20260913/`. Paint,
theme, scrollbars, and in-progress pointer capture remain outside this slice.

Run's collapse-control stylesheet route is retired through the accepted closed
`noCollapse` frame option: the shared template omits the control, Run retains
its close-only chrome and interactions, and the app stylesheet plus global and
per-window delivery paths are deleted. Focused validation passes 25 tests with
88 assertions; the inspected before/after crop differs only at the input caret.
Evidence is in `/private/tmp/renderer-run-no-collapse-final-20260908/`, with
parent acceptance in `/private/tmp/renderer-parent-no-collapse-20260908.log`.
The dead boot-panel shadow adoption and unused dialog `styles` option are also
removed; `css/boot-session.css` remains globally delivered for its light-DOM
curtain. The typecheck gate passes and repo-wide caller inspection finds no
remaining dialog or `mountWindow` app-style caller.

The bounded DOM-owned base-sheet correction is accepted. WindowBody and
Surface shadow roots now synchronously adopt the universal layered base and
live rule sheet inside the DOM renderer. The public `appStyles`, `layeredBase`,
WindowFrame resource registry, and Surface style-provider routes are deleted.
Standalone construction before `gui-app.ts`, later live-rule insertion,
same-frame body replacement, and synchronous adoption failure with clean retry
are covered. Parent validation passes 3,270 tests with 31,285 assertions plus
all four gates and the retained browser aggregate. The corrected same-tree
counterfactual uses exact prechange unlayered rule text on real Folder Sync,
Wayland-host, and Droplet console callers; each unobstructed PNG pair is
byte-identical. This is a bounded cascade counterfactual, not a full-revision
visual comparison, and the Wayland case covers mounted chrome and its canvas,
not a guest buffer or interaction. Evidence is in
`/private/tmp/renderer-dom-owned-base-candidate-v2-20260908/`,
`/private/tmp/renderer-dom-owned-base-cascade-ab-20260908/`, and
`/private/tmp/renderer-parent-base-ellipsis-final-20260908/EVIDENCE.md`.
The follow-up document live-sheet deletion is accepted as a bounded slice. The
dynamic style-rule/keyframe API has no production caller; mount-local retained
CSS makes `layout.hidden` authoritative even for a valid recipe-less flex
snapshot and already owns typed Throbber reduced-motion behavior. Document
adoption is removed from `gui-app.ts` and the taskbar shell route while the
accepted five-sheet shadow tuple remains intact. Fresh focused browser evidence,
the retained browser aggregate, exact six-file sources and hashes, and the
coordinated 3,275-test/all-gate result are in
`/private/tmp/renderer-document-live-deletion-accepted-20260913/EVIDENCE.md`.
The original September 8 temporary files were cleaned; current hashes exactly
match their previously recorded values, but those originals cannot now be
rehash-checked. This acceptance does not extend to the overall migration.
Active paper-frame presentation remains open.

The bounded contract leading into that work is accepted: `paper?: boolean` is
the only public/program frame variant, Stickies is its sole caller, the DOM
`skin="paper"` marker remains renderer-private, and dead native skin string
accessors are removed. Parent validation passes 3,289 tests with 31,353
assertions across 477 files and all four gates. Evidence and its browser/test
freeze limitations are recorded in
`/private/tmp/renderer-paper-contract-candidate-20260913/EVIDENCE.md`; no active
paper behavior or cross-renderer parity is accepted by this rename.

Native Yoga calculated Grid tracks are accepted at pinned Yoga
`983008479dc44b64503071c9ee8d76c6704ff309`: the grid-only linear
representation preserves a percentage coefficient plus point offset, resolves
intrinsic percentage tracks in the native second sizing pass, clamps negative
used track sizes, supports direct row/column/auto-track C/Wasm setters, rejects
calculated values on legacy one-float/minmax paths, and maps standalone `fill`
to native 100%. Provenance is 849 base plus four authored native regressions.
The bounded native subgrid-row and ordinary-padding integration is accepted on
the existing pin with 10 focused tests/69 assertions, generated-artifact checks,
894 native tests, 28 byte-identical Calculator PNGs, and a parent 3,289-test
all-gate run. Evidence is in `/private/tmp/parent-yoga-focused-20260913.log`,
`/private/tmp/parent-yoga-generated-20260913.log`,
`/private/tmp/renderer-parent-yoga-native-20260913.log`, and
`/private/tmp/parent-paper-yoga-full-20260913.log`. The exploratory upstream
refresh remains unaccepted. The empty-grid fast path is still wrong: a no-child
grid with one fixed 20px track on each axis and 20px padding measures 40x40
rather than 60x60. General repeat/auto-fit also remains open; this is not full
Grid acceptance.

The bounded Yoga flex private-adapter correction is accepted. It clears only
internal config bit 16 while preserving all other bits, and the exact public
grow fixture corrects 60/30/30 to 180px per child. Parent verification passes
11 focused tests with 71 assertions, 3,294 full tests with 31,382 assertions,
all gates, and 28 byte-identical Calculator PNGs. No separate future flex
erratum remains from this finding.

The bounded shaped-text foundation and Paragraph ellipsis lowering are accepted. `SkiaText` uses one owned
Paragraph authority for measure and paint; conditional synthetic italic,
whole-input glyph coverage, empty-content width normalization, native-metric
unbreakable overflow, and ellipsis-as-implicit-nowrap have focused coverage.
The accepted result is 11 tests with 1,114 assertions, with an independent 30
tests and 1,415 assertions recorded in
`/private/tmp/renderer-step6-parent-shaped-nowrap-20260908.log`; exact source
and evidence are in
`/private/tmp/renderer-step6-shaped-text-foundation-20260908/`. Typography
Ellipsis keeps natural single-line intrinsic measurement and whole-input glyph
admission, while paint uses native max-lines-one U+2026 at the supplied width
and authored alignment with caller clipping authoritative. Parent validation
passes 40 tests with 2,335 assertions; five CPU scenarios and 28 PNGs remain
unchanged. Evidence is in
`/private/tmp/renderer-step6-ellipsis-implementation-20260908/` and
`/private/tmp/renderer-parent-ellipsis-consumer-20260908.log`. The bounded
weight audit also confirms current native equivalence for production weights
400–700; evidence is in `/private/tmp/renderer-step6-weight-conformance-20260908/`.
Typography remains open for arbitrary host-supplied/variable weights,
preformatted whitespace, emergency breaking, and supported multi-break
below-min behavior. Required subgrid remains open. This
checkpoint does not complete any original milestone or remove any requirement
from the matrices below.

| Remaining milestone | Required work | Evidence for completion |
| --- | --- | --- |
| Reusable toolkit backend | Finish the actual widget/recipe inventory, including delegated native editing and custom text input/IME integration, select controls, Progress animation, scrolling, overlays, focus, accessibility, and required grid/layout behavior | Per-feature shared contracts plus recording/DOM/Skia/host coverage; real editing-session/IME checks where available; unsupported cases explicit; no claimed required feature left as a no-op |
| Renderer-independent desktop | Inject semantic desktop/window services; move hardwired mounting out of app lifecycle; support window activation, ordering, modality, menus, dialogs, popovers, viewport, persistence, and global/local keyboard routing | The same supported apps launched through normal desktop lifecycle on DOM and opt-in canvas; multi-window and multi-environment tests |
| Capability boundaries | Inventory and migrate vendor/native surfaces such as editors, PDF, media, embedded web/engine surfaces; declare required/optional host capabilities and explicit support/failure results | Typed app-facing contracts, no vendor/native handles or browser-shaped opaque objects; admission tests for available/unavailable implementations before dependent UI mounts |
| Native host | Select and implement a native presentation/input adapter after verifying its requirements and dependencies | The same calculator and supported UI in a real native window, without a browser/webview, including resize/input/close and cleanup |

Keep the dependency policy from the original plan. Recheck upstream versions when
dependency work resumes; preserve exact provenance/build pins and required grid
tests. Do not upgrade unrelated dependencies or restore old v2 binaries.

For later hosts, the application construction remains the same. The composition
root chooses concrete services (proposed factory names):

```ts
const environment = await createCpuSkiaEnvironment({ size: { width: 320, height: 480 } });
// Later: createBrowserCanvasEnvironment(...) or createNativeSkiaEnvironment(...).
const root = new Window({ frame: CALC_FRAME_OPTIONS });
environment.mount(root);
mountCalc(root);
```

Only the host factories initialize WASM, surfaces, assets, input devices, and
presentation. Creating a CPU image proves browser-free rendering; the later
native-window milestone additionally requires a real OS event loop and window.
Do not report one as evidence for the other.

## Verification and guardrails for every subsequent change

1. **State the owner first.** Each slice identifies the shared semantic contract,
   each operation's shared or native executor, renderer mechanics, host effects,
   and code it replaces. If this cannot be
   stated clearly, do the contract work before implementing the feature.
2. **One behavioral specification.** Shared tests assert state/effect/event
   traces. Adapter tests exercise both action proposals and native observations,
   including echo suppression. Real browser tests use trusted input, not just
   synthetic events. Pixel tests remain independent rendering evidence.
3. **Guard both dependency directions and behavior placement.** Enforce no DOM or
   vendor imports in shared UI and no GUI-runtime imports in platform adapters.
   Review new control-kind branches in adapters: paint/geometry and declared
   native-peer integration are allowed; independent copies of custom selection,
   activation, or navigation policy are rejected. An import checker alone cannot
   establish this distinction.
4. **No one-backend feature completion.** Every required feature row lists shared
   semantics, DOM adapter, raster adapter, CPU/browser/native-host applicability,
   lifecycle coverage, and known deviations. Recording, CPU, browser canvas, and
   native OS operation are different evidence categories.
5. **Delete after migration.** Acceptance includes removal of duplicate policy,
   stale protocols, special synchronization paths, and tests that only exercise
   the retired implementation. Do not hide them behind compatibility switches.
6. **Keep verification usable.** Split the large browser runner into focused
   contract suites with progress output and an aggregate suite. Use explicit
   readiness/committed-state checks rather than accumulating sleeps. Continue to
   run the required aggregate checks for milestones and all four repository
   gates before pushing; do not weaken compiler or dependency filtering.
7. **Review at boundaries.** Review after the corrected Button/calculator slice,
   after removal of duplicated control policy, and before desktop integration.
   Once this plan is approved, routine work within a slice proceeds without
   repeated permission requests. A material ownership/scope change is surfaced
   before expanding implementation around it.
8. **Report requirements, not activity.** Maintain one current completion matrix
   tied to the original plan and this correction. Reports state which requirement
   is proven, what remains, and the exact evidence. Passing a narrow fixture or
   adding more controls is never a claim that a milestone is complete.

For example, guardrails must catch both forbidden imports and misplaced behavior:

```ts
// Proposed gate-test API: this must fail even if the file has no DOM types.
expectImportGateToReject({
  file: "sdk/platform/renderer/example.ts",
  source: 'import { Button } from "../../gui/widgets/button.ts";',
});
expectCompilerGateToFail({ compilerExitCode: 1, diagnostics: "" });
expectCompilerGateToFail({ compilerMissing: true });

// Review example inside a painter: allowed realization.
if (node.kind === "radio") paintRadio(node.state.control.checked);

// Review example: allowed delegation with typed observation/acknowledgment.
nativeEditor.applyReplacement(command);

// Review example inside a renderer: rejected duplicate custom policy.
if (node.kind === "radio") uncheckOtherRadiosAndEmitChange(node);
```

The allowed and rejected implementations can have equally valid import graphs.
The ownership inventory,
shared behavior tests, and review of backend branches are therefore required in
addition to the mechanical gate. For each migrated control, adapter tests should
also observe the logical operation and notification counts; a correct final value can
hide a duplicate activation followed by reconciliation.

## Recovery acceptance

Before declaring the architectural correction complete, demonstrate all of these:

- The real calculator still renders all controls and works without a browser,
  with genuine grid layout and no app-specific backend branches.
- Activation, checked/radio selection, slider value/commit behavior, and semantic
  focus/scopes have explicit common contracts and one executor per operation.
  Custom algorithms live in shared behavior; native delegation is named and tested.
- Native controls retain appropriate browser behavior without double transitions,
  duplicate notifications, or state/ARIA divergence.
- Adapter observations, failed host effects, reentrant callbacks, initial mount
  rollback, native blur, capture loss, and late completion after remount have
  explicit and passing contracts.
- The text-session design specifies editing ownership, composition/selection,
  programmatic replacement, acknowledgment, and undo semantics. Full text/IME
  implementation remains a later toolkit requirement, not a calculator blocker.
- No remaining unclassified backend policy or undocumented ownership exception.
- Required compiler/import gates execute and fail correctly; tests and visual
  evidence match the scope of the claims.
- The status matrix still shows the remaining toolkit, desktop, capability, and
  native-host requirements. None are silently dropped because recovery succeeded.

The bounded typed retained paper-appearance correction is accepted: `Window` retains one
copied and frozen paper appearance, Stickies updates its color ID and palette
atomically, DOM realizes the five inherited paper properties, and Skia derives
an isolated per-tree accent from the retained root while reading all other
tokens from the live host palette. Mount, patch, malformed-batch, remount,
two-tree isolation, update, and reset cases are covered by the 48-test,
983-assertion focused run. Evidence is under
`/private/tmp/renderer-paper-appearance-candidate-20260913/`; the matched
old-source browser reconstruction is under
`/private/tmp/renderer-paper-appearance-before-browser-20260913/`. Keep the
missing Skia `paper-window`/`ruled-note` recipes and the remaining chrome/theme/
scrollbar work explicit rather than treating typed palette retention as full
paper paint parity. The matched captures are structurally and semantically
preserved but have small unexplained pixel residuals and are not byte-identical.

The composing Enter/Escape guard is now accepted as a bounded prerequisite for
future editing sessions. Shared text controls return no callback or handled
response for composing Enter/Escape, while ordinary key behavior is unchanged.
Focused evidence passes 4 tests with 19 assertions and the synthetic DOM probe
confirms routing without claiming real OS IME coverage; see
`/private/tmp/renderer-text-compose-guard-evidence-20260913.md` and
`/private/tmp/parent-text-compose-guard-20260913.log`.

Treat the dormant replacement protocol's composition and undo fields as policy
requirements, not supported executor capabilities. The read-only Chromium
probe found no cancellation acknowledgment and no preserved undo through value
assignment or `setRangeText`; deprecated `execCommand` is diagnostic evidence
only. A first implementation may expose composition defer and an explicitly
proven reset policy, but it must return unsupported-policy for composition
cancel or undo preserve until the selected host demonstrates the operation,
completion acknowledgment, lifecycle behavior, and real IME/browser coverage.
The probe is preserved at
`/private/tmp/renderer-native-text-replacement-probe-20260913.md`. Do not infer
an integrated editing session from this design checkpoint. Font integration is
accepted separately in the later bounded entry below.

The authored-geometry boundary is accepted as a bounded Step 5 slice. One typed
capture preserves pixel and percentage lengths, explicit zero, and `null`
defaults and replaces seven native `frameStyle()` callers. Maximize/snap
restoration retains the authored representation, collapse retains expanded
height, and failed DOM projection restores the exact child/outer-host style and
canvas backing before repaint. Durable geometry persistence remains numeric;
Skia has no stacking host, returns `zIndex: null`, and rejects z-index writes.
Parent focused verification is 43 tests/340 assertions, the Bun 1.4.2 aggregate
is 3,299 tests/31,428 assertions with all four gates green, and all 28 Calculator
PNGs are byte-identical with decoded AE 0. Evidence is in
`/private/tmp/renderer-authored-geometry-final-20260913/EVIDENCE.md` and
`/private/tmp/parent-authored-geometry-final-focused-20260913.log`.

The browser fixture emulates only the exact `canvas.yore-win-host` relationship
used by production; it is not live compositor acceptance. Keep the preexisting
snap transaction, stale semantic mapping, and generic orphan-sheet findings as
later desktop-integration debt. The later bounded font entry records its accepted 3,304-test live integration. Neither
this slice nor the staged font result completes Step 5 or the full plan.

The bounded font integration is accepted in the live tree. Its 34 reviewed
hunks preserve authored geometry and integrate the reproducible pinned
CanvasKit 0.42.0 source correction for native 26.6 line advance. Normal CSS
line-height remains unchanged; forced struts are explicit only, `SkiaText`
privately owns its provider, and paragraphs borrow that provider. Bun 1.4.2
passes all four gates at 3,304 tests and 31,449 assertions. The five Calculator
scenarios produce 28 PNGs byte-identical to the staged candidate, including the
intentional explicit-line-height shift from 290 to 290.296875.

Actual service-worker browser evidence resolves VT323 plus Noto Sans Symbols for
UI and mono stacks, and inspected artifacts cover paired arrows, `gyp`, and the
integrated Skia UI/display fallback. Use
`/private/tmp/font-live-accepted-20260913/INDEX.md`,
`/private/tmp/font-live-final-*.log`,
`/private/tmp/font-live-final-browser.png`, and
`/private/tmp/font-integrated-fallback-20260913.png` as the acceptance record.
Keep full typography, native-host, IME, preformatted-text, decoration, and
automatic font readiness open. This bounded acceptance does not complete Step 5
or the full plan.
The final index SHA-256 is
`71eec1a1fc2c1e1644599e375306cbfbda4e61a63037b41cce1314a354a819ba`.
No exact full-workspace predecessor was physically retained; use the per-path
hashes, reviewed patch, and accepted geometry evidence as the predecessor
record. The combined clone is the candidate, and the rejected blank capture has
no established cause.

The three-selector CardTable DOM redundancy deletion is accepted as a bounded
Step 5 slice. Retained state authors card position, size, clipping, cursor,
touch behavior, background, and shadow; native box sizing, borders, radii,
root-board touch policy, pile/background paint, and card-back presentation stay
open. The exact incremental diff is
`d178ca112172305fffa6c428e1d631f58a1a1033d36781680fea9aefc347e734`,
the final source is
`c441c465ad602360a875882f3df55c4e5ae98f051d036f8834a37c0f5218fb27`,
and evidence is in `/private/tmp/renderer-cardtable-dom-delete-20260913/`.

Hearts and Solitaire each retain 52 cards with exact whole-Window RGBA crops;
the only full-page difference is the clock box at 913,742–919,751. Trusted
selection, invalid-drag return, stock z-index 120→117, and board-gap pixel probes
pass. Focused results are 27 tests/135 assertions; all four Bun 1.4.2 gates pass
at 3,304 tests/31,449 assertions, and all 28 Calculator PNGs are byte-identical
to the accepted font baseline. Do not infer Skia CardTable parity or completion
of Step 5 from this deletion.
