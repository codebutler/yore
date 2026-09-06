# #950 — Fluent retained UI kernel design

**Status:** approved for implementation
**Supersedes:** `docs/superpowers/specs/2026-08-14-627-delete-the-coercion-seams.md`
and the `Widget -> El` architecture described by the older #627 phase plans

## 1. Decision

YoreUI is a retained-mode toolkit. A `Widget` is a stable semantic object with
owned state and children. Constructing a widget never creates a browser node.
Mounting a widget tree attaches it to a private renderer, and subsequent fluent
calls or reactive bindings patch the retained state. Applications compose
widgets and receive toolkit value samples; they never receive renderer objects.

The existing one-shot `ViewSetup`, ownership-root, signals, and keyed
`mapArray` seam remain. Existing semantic fluent calls remain source-compatible:

```ts
new Box().flexCol().gap(8).children([
  new Label().text("Hello"),
  new Button().text("Save").onPress(save),
]);
```

No JSX, virtual DOM, render loop, or custom layout engine is introduced.

## 2. Layering and dependencies

```text
js/** and js/apps/**
  views, application state, commands, window/application policy
                         |
                         v
sdk/gui/
  widgets, retained state, ownership, layout/paint/semantics,
  controls, collections, overlays, capability-widget contracts
                         |
                         v
sdk/platform/renderer/
  renderer port, DOM attachment, browser event conversion,
  measurement/focus/selection/capture, native capability implementations
                         |
                         v
browser DOM/CSS and vendored browser libraries
```

Dependencies point downward. `sdk/gui` must compile without `lib.dom`; the DOM
renderer is the only module that may associate a native node with a widget.
The association and attachment token are private and cannot be unwrapped or
forged by a program.

## 3. Retained representation

Every widget owns a `WidgetState` for its whole lifetime:

```ts
interface WidgetState {
  readonly id: WidgetId;
  readonly kind: WidgetKind;
  parent: WidgetState | null;
  readonly children: WidgetState[];
  content: ContentState;
  layout: LayoutState;
  paint: PaintState;
  control: ControlState;
  semantics: SemanticsState;
  interactions: InteractionState;
  lifecycle: "detached" | "mounted" | "disposed";
}
```

`WidgetId` is process-local identity, not serialized state. `WidgetKind` is a
closed semantic vocabulary (`box`, `row`, `label`, `button`, `text-field`,
`list`, `window`, and capability kinds), not a public element/tag name.

State uses typed toolkit values:

- lengths: pixels, percent, fraction, auto, min/max/clamp;
- layout: row/column/grid/stack, gap, insets, alignment, constraints,
  overflow, scroll axes, and split tracks;
- paint: token/color, surface recipe, border, radius, shadow, opacity,
  typography, and named pseudo-state refinements;
- content: text/text runs, icon/image source, or owned widget children;
- control: value, checked/selected/enabled/read-only/progress plus transient
  control state owned by the renderer;
- semantics: role, accessible name/description, value metadata, focus order,
  live region, and state flags;
- interactions: toolkit action handlers receiving typed samples only.

The first renderer may translate these values to elements and CSS. Arbitrary
selectors, classes, attributes, property names, style strings, or tags are not
part of the application-facing model.

## 4. Identity, ownership, and lifecycle

A widget has at most one parent and at most one mounted renderer attachment.
The following rules are invariant:

1. `child` adopts an unparented widget. Adding an already-owned widget reparents
   that same instance; it never clones or rebuilds it.
2. Reparenting inside one renderer preserves the attachment and all transient
   state. Reparenting across renderer roots detaches and reattaches the same
   widget state while preserving widget identity.
3. Removing a child detaches it but does not dispose it. Explicit disposal or
   disposal of its owning subtree is terminal.
4. Disposing is depth-first and idempotent. It releases reactive subscriptions,
   input/capture/focus registrations, renderer resources, capability resources,
   and then the attachment.
5. A disposed widget cannot be mounted, reparented, or mutated. Development
   builds fail loudly on such use.
6. A `ViewSetup` ownership root owns its returned root widget. `dispose()` tears
   down both the reactive owner and the widget subtree exactly once.

Keyed collections retain one child ownership scope per key. Reordering issues a
move of the existing child. Removing a key disposes that key's scope and child;
adding it later creates a new identity. Duplicate keys are an error. The
existing reference-keyed `mapArray` behavior remains compatible while a typed
`List<T>.key(...)` surface is added.

## 5. Mounting and renderer contract

The GUI layer talks to a renderer through a private port. The port deals in
toolkit concepts rather than browser objects:

```ts
interface RendererPort {
  mount(root: WidgetState, target: RenderTarget): MountedTree;
  apply(tree: MountedTree, patches: readonly RenderPatch[]): void;
  unmount(tree: MountedTree): void;
  command(tree: MountedTree, command: RenderCommand): Promise<RenderResult>;
}
```

`RenderTarget`, `MountedTree`, and renderer attachments are opaque private
types. Programs and ordinary widget implementations never receive them.

`RenderPatch` is discriminated and semantic: insert/move/remove child, content,
layout, paint, semantics, control state, handler presence, and capability
configuration. It is not a generic `setAttribute`, `setStyle`, `query`, or
`callMethod` protocol. Renderer-specific lowering decides element choice,
attributes, CSS, listeners, and native objects.

The DOM renderer owns:

- native node creation and the widget-to-node weak association;
- DOM ordering and translation of layout/paint/semantic state;
- native listeners and conversion to toolkit samples;
- browser focus, selection, scrolling, pointer capture, and observation;
- capability hosts and vendored browser-library integration;
- all cleanup required by an attachment.

The renderer must not import application modules or branch on app id, window
title, class name, executable, or content.

## 6. Scheduling and patch batching

Construction only mutates detached retained state and emits no renderer work.
Mount realizes the complete initial subtree in one renderer transaction.

After mount, each state mutation records a typed patch. Patches are coalesced
per widget/property and flushed at the end of the current reactive turn. Child
order operations preserve their order. Disposal cancels obsolete queued
patches. A renderer command that depends on current layout or control state
(`focus`, `measure`, `scrollTo`, selection reads/writes, capture) first flushes
the pending batch synchronously, then executes against the realized tree.

Event routing follows this order:

1. the renderer converts the native event to an immutable toolkit sample;
2. capture handlers run root-to-target, then bubble handlers target-to-root;
3. handler writes join the current batch;
4. the batch flushes after routing unless a synchronous command forced it;
5. default suppression/capture requests are explicit sample operations.

No application callback receives a browser event or target.

## 7. Focus, capture, measurement, selection, and scrolling

These are renderer commands exposed through narrow widget capabilities:

- `Focusable`: `focus`, `blur`, `bindFocused`, focus traversal metadata;
- `Scrollable`: offset/extent samples, `scrollTo`, `scrollIntoView`;
- `Measurable`: size/rectangle observation in toolkit geometry values;
- `PointerCapture`: capture/release by toolkit pointer id;
- `TextControl`: value, caret/selection offsets, composition and submit events;
- `RichTextEditor`: document/value selection, commands, clipboard, undo/find;
- `WindowSurface`: frame/stack/focus/capture mechanics without window policy.

Focus, caret, selection, scroll offset, hover, pressed state, composition, and
native undo survive ordinary state patches and keyed moves because patches do
not replace the attachment. A capability may define which configuration change
requires reinitialization; that reset must be explicit and tested.

## 8. Capability widgets

A capability widget is a retained widget with a narrow domain API and a private
renderer-owned implementation. Its lifecycle is:

1. construction records configuration only;
2. mount creates the native capability and returns no native value upward;
3. configuration patches update it in place;
4. domain events cross upward as values;
5. detach pauses resources when useful; reattach resumes the same widget;
6. dispose releases streams, workers, observers, media, canvases, editors,
   engines, object URLs, and vendored instances exactly once.

Required families include canvas/graphics and SVG surfaces, rich-text and code
editors, audio/video, web views, engines/emulators, and advanced data grids.
Third-party code may receive native objects only inside the renderer-side
capability implementation.

## 9. Windows and overlays

`AppWindow`, menus, dialogs, sheets, popovers, tooltips, desktop, taskbar, and
notifications are retained widget trees. Application/window policy remains in
`js/**`: singleton/instance routing, dirty-close decisions, virtual-desktop
membership, Amp docking policy, taskbar ownership, and modal parent choice.

The renderer owns mechanics: native mount target, z-order realization, focus,
drag/resize/capture, clipping, measurement, stacking, and animation. The
semantic window model must preserve the complete #874 inventory: drag, resize,
collapse, maximize, snap, minimize/restore, keyboard routing, modal/sheet
choreography, docking, virtual desktops, dirty-close, and
`TOPIC_BEFORE_CLOSE`.

## 10. Structural tests independent of DOM

The retained kernel is tested with a recording renderer that contains no DOM.
Tests must prove:

- construction creates no renderer attachment;
- initial mount records one complete semantic tree;
- state changes coalesce into the expected typed patches;
- child adoption, reparenting, removal, and ordering preserve identity;
- keyed reorder retains children and keyed removal disposes exactly once;
- view/root/child disposal is idempotent and releases subscriptions;
- commands flush pending state before execution;
- no mutation or remount is accepted after disposal;
- capability mount/detach/reattach/dispose ordering;
- renderer failures cannot leave half-mounted ownership state.

Renderer contract tests run the same fixtures against the recording renderer
and DOM renderer. Playwright then verifies real keyboard/pointer behavior,
focus, caret, selection, composition, scrolling, resize, drag, modals, cleanup,
zero `pageerror`, and visual parity against a known-good revision.

## 11. Compatibility path from the current implementation

Migration is deliberately beneath the fluent API:

1. Introduce `WidgetState`, the recording renderer, DOM renderer, scheduler,
   and structural tests. `Widget` constructors record a semantic kind only.
2. Route current fluent methods into retained state. During the transition a
   renderer-private legacy lowering may accept the existing fixed style and
   semantic-attribute vocabulary; it is not public and cannot be expanded.
3. Mount existing `Window`/`mountView` trees through the renderer. An internal
   compatibility attachment may realize old specialized widget internals on
   demand, but construction still creates no node.
4. Move ordinary widgets family by family to typed layout, paint, content,
   controls, collections, focus, and semantics. Delete each compatibility
   lowering when its last caller moves.
5. Replace each application escape hatch with a reusable widget/capability,
   migrate every consumer, and delete the old path in the same change.
6. Move shell/windows/overlays through the same retained model and preserve the
   #874 behavior inventory.
7. Delete `Widget.el`, `Host`/`El` exposure, `hostEl`, `attachPlatform`,
   `mountInto`, `adoptEl`, generic `rootCss`, app-local DOM drivers, coercions,
   raw window expandos, GUI DOM allowlists, and the driver compilation unit.
8. Replace temporary gates with one invariant: browser APIs may occur only in
   renderer/platform implementation files.

Compatibility is not permission to add a new escape hatch. A semantic fluent
method is preserved even when its current implementation maps to CSS. A method
that merely exposes browser mechanics is replaced by a durable typed concept.

## 12. Stage acceptance

- **Kernel:** Tasks mounts unchanged through the retained renderer and proves
  text input, keyed rows, controls, focus, scrolling, bindings, and disposal.
- **Core:** ordinary `sdk/gui` widgets no longer create platform `El` objects;
  layout/paint/content/control/collection/focus/a11y state is retained.
- **System UI:** all shell surfaces and window mechanics use retained widgets;
  the #874 inventory passes.
- **Capability proof:** Page/`RichTextEditor` (preferred) or Sheet/data-grid
  retires its host handout and passes the full #862/#877 behavior inventory.
- **Fleet:** every remaining escape hatch is replaced by a reusable concept,
  with parity tests and the obsolete route deleted.
- **Final:** every closure criterion in #950 is proven by inventory, static
  gates, contract/unit tests, real-input Playwright, and visual comparison.

## 13. Rejected designs

- Renaming DOM operations behind `El`, `Host`, handles, or coercion functions.
- A public generic renderer protocol shaped like elements, styles, selectors,
  attributes, events, ranges, or observers.
- A universal foreign/native host.
- Re-rendering a declarative tree on signal changes.
- Structural browser types, `unknown`, casts, or branded substitutes crossing
  into programs.
- App-specific renderer branches or platform helpers.
- Rewriting already-semantic fluent application code.
