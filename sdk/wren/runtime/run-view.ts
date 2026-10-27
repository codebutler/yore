// Wrench run window body — one running form. UI only: the same
// `types.type(type).build("run", props)` widgets the designer shows, each
// placed itself (Widget.move and its per-axis sizing) at its stored
// rectangle on a form-sized box. The content is
// built when the form LOADS and lives until it unloads; a window is attached
// only while the form shows (runtime.ts mounts one with contentWidth/
// contentHeight equal to the form's client size, so the box fills the body
// exactly). Hiding detaches the content and drops the window, so the next
// show — modal or not — gets a fresh window around the same live controls.
//
// Order: controls are added in TabIndex order, so Tab walks them the way
// the designer numbered them, and each one's z-index carries the z-order
// (the document's control order) — the two no longer fight over DOM order.
// A control inside a container (a Frame, a Box) is placed in
// that container's widget, from its top-left: it moves, hides and clips with it,
// and a disabled container makes everything in it inert (VB6). The
// RadioButtons of one container are one native group. A Row or Box lays
// its controls out in a flow box (the toolkit's row/column layout); every
// other control stays where its anchors put it as its container — the form,
// when the user resizes its window — changes size. Input (keys,
// pointer, focus) is reported as values, once, for the innermost control it
// reached; what an input MEANS (an event, an access key, the Default button) is runtime.ts's call.

import {
  Box,
  type Widget,
  foregroundColor as fg,
  transparentColor,
  windowColor as bgWindow,
  type KeyStrokeSample,
  Window,
  Style,
} from "../../gui/toolkit.ts";
import { colorOf } from "./controls/appearance.ts";
import {
  controlShape,
  type AnyControlInstance,
  type ControlRegistry,
  type PropValue,
} from "./controls/registry.ts";
import {
  controlById,
  flowOfControl,
  parentMap,
  slotNames,
  type ControlSpec,
  type FormDoc,
  type Rect,
  type Size,
} from "./form-model.ts";
import {
  anchoredRect,
  effectiveAnchors,
  flowDirection,
  flowOf,
  modesOf,
  realizedModes,
  type ControlModes,
  type FlowProps,
} from "./layout.ts";
import { applyFlow, flowHost, placedHost } from "./flow-host.ts";
import { pointLabels } from "./label-targets.ts";

export interface RunControl {
  /** The control as it was when Run began (or as code made it with new());
   *  `name`/`type`/`id` never change. A control made at run time has no
   *  name. */
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  /** Live geometry: where the run view last placed it. Code that moves the
   *  widget itself is seen when the form next re-anchors. */
  rect: Rect;
}

/** One input on a control or the form, as values. `x`/`y` are relative to
 *  the control (or form) it landed on; `clientX`/`clientY` are the same
 *  point in the page's coordinates. */
export type RunInput =
  | { readonly type: "key"; readonly sample: KeyStrokeSample }
  | { readonly type: "focus"; readonly focused: boolean }
  | {
      readonly type: "pointer";
      readonly phase: "down" | "up" | "move";
      readonly button: number;
      readonly buttons: number;
      readonly shift: boolean;
      readonly ctrl: boolean;
      readonly alt: boolean;
      readonly meta: boolean;
      readonly x: number;
      readonly y: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  | { readonly type: "click" }
  | { readonly type: "dblclick" };

export interface RunView {
  readonly controls: ReadonlyMap<string, RunControl>;
  /** The form-sized box the controls sit on (the body's only child). */
  readonly form: Box;
  /** Put the content in a window (a show), or in another host: a made
   *  visual's full-desktop layer (G5), which the form fills. `seeThrough`:
   *  a form with no BackColor of its own lets what is behind it show (a
   *  wallpaper's desktop) instead of the window colour. `hostKeys`: the
   *  host hands the view its key strokes itself (`windowKey`), from a
   *  listener it registered first — a run window's, so the form hears a key
   *  before the window's command chords do. */
  attach(
    window: Window | Widget,
    options?: { readonly seeThrough?: boolean; readonly hostKeys?: boolean },
  ): void;
  /** A key stroke in the window it is attached to, for the onWindowKey
   *  handlers (a host that registered its own listener: `hostKeys`). True
   *  when one consumed it. */
  windowKey(sample: KeyStrokeSample): boolean;
  /** Take the content out of its window, keeping it alive (a hide). */
  detach(): void;
  setRect(id: string, rect: Rect): void;
  /** Spacing, Padding, Justify or Align changed: the flow box and its children follow. */
  setFlow(id: string): void;
  /** Copy a flowed or hugging control's laid-out rectangle into `rect` (a
   *  no-op until it is on screen). */
  syncFlow(id?: string): void;
  /** WidthSizing or HeightSizing changed: the control's host follows. */
  setSizing(id: string): void;
  /** Enabled changed: a container's contents follow it (inert when off). */
  setEnabled(id: string, enabled: boolean): void;
  /** The container a control sits in (null = the form). */
  parentOf(id: string): string | null;
  /** Whether every container around the control is visible and enabled. */
  reachable(id: string): boolean;
  /** Give the form itself the focus (no control can take it). */
  focusForm(): void;
  /** `this.add(b)` / `group1.add(b)`: place a control code made (or took off
   *  a form) on this form, in `parent` (null = the form), at its rect, on
   *  top of its siblings. */
  addControl(control: RunControl, parent: string | null, slot?: string): void;
  /** `b.remove()`: take a control off the form. Its instance lives on (code
   *  still holds it); only its place here goes. */
  removeControl(id: string): RunControl | null;
  /** bringToFront (0: in front of every control) / sendToBack (1: behind them all). */
  setZ(id: string, position: 0 | 1): void;
  setFormSize(width: number, height: number): void;
  /** The form's client area changed size (its window was resized, or code
   *  set Width/Height): the form's anchored controls have followed. */
  onFormResize(fn: (width: number, height: number) => void): void;
  /** Input on one control (id) or the form itself (id = ""). */
  onInput(fn: (id: string, input: RunInput) => void): void;
  /** Every key stroke in the window, after the focused control saw it. Return
   *  true to consume it (an access key, Enter on the Default button). */
  onWindowKey(fn: (sample: KeyStrokeSample) => boolean): void;
  dispose(): void;
}

/** A control's sizing modes as the running control has them now (code may
 *  have changed them). */
function liveModes(control: RunControl): ControlModes {
  const kind = controlShape(control.spec.type);
  return realizedModes(
    modesOf({
      widthSizing: control.instance.get("widthSizing"),
      heightSizing: control.instance.get("heightSizing"),
    }),
    kind.container && !flowOfControl(control.spec),
  );
}

/** A control's anchors now: its Anchor pins, and both edges on a Fill axis. */
function liveAnchors(control: RunControl) {
  return effectiveAnchors({
    anchor: control.spec.props.anchor ?? null,
    widthSizing: control.instance.get("widthSizing"),
    heightSizing: control.instance.get("heightSizing"),
  });
}

/** A flowing Box's flow props as the running control has them now. */
function liveFlowProps(control: RunControl): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const key of ["gap", "padding", "justify", "items"]) out[key] = control.instance.get(key);
  return out;
}

function formPaint(color: string | null) {
  return colorOf(color) ?? bgWindow();
}

type PointerSample = Parameters<Parameters<Widget["onPointer"]>[0]>[0];

/** Where a placed control's input goes: the view it is on now. */
interface InputRoute {
  key(sample: KeyStrokeSample): void;
  focus(focused: boolean): void;
  pointer(event: PointerSample): void;
  resize(width: number, height: number): void;
}

// A control's widget outlives its place on a form (code takes it off one
// form and adds it to another), and a widget's handlers cannot be taken
// back: they are wired once and follow this.
const routes = new WeakMap<Widget, InputRoute>();

function route(widget: Widget, to: InputRoute): void {
  if (!routes.has(widget)) {
    widget.onKeyStroke((sample) => routes.get(widget)?.key(sample));
    widget.onFocusChange((focused) => routes.get(widget)?.focus(focused));
    widget.onPointer((event) => routes.get(widget)?.pointer(event));
    // Resize bubbles: only the control's own size is its resize.
    widget.onResize(({ id, width, height }) => {
      if (id === widget.id) routes.get(widget)?.resize(width, height);
    });
  }
  routes.set(widget, to);
}

export function buildRunView(types: ControlRegistry, doc: FormDoc): RunView {
  let window: Window | Widget | null = null;
  // The form itself can hold the focus (never by Tab): when no control can,
  // the keys still reach the form's KeyDown, as a VB6 form with no enabled
  // control gets them.
  const form = new Box()
    .relative()
    .flexNone()
    .w(doc.form.width)
    .h(doc.form.height)
    .clip()
    // Its own stacking context: sendToBack gives a control a negative z-index,
    // which must stay above the form's background.
    .z(0)
    .tabIndex(-1)
    .focusStyle(new Style().outline(transparentColor(), 0));
  // The form's BackColor is its window's background (the Form's own, which
  // code sets with `this.background = …`): the form box is transparent.
  /** Each placed control's widget. */
  const hosts = new Map<string, Widget>();
  const controls = new Map<string, RunControl>();
  const inputs: ((id: string, input: RunInput) => void)[] = [];
  const keys: ((sample: KeyStrokeSample) => boolean)[] = [];
  const emit = (id: string, input: RunInput) => {
    for (const fn of inputs) fn(id, input);
  };
  let front = doc.controls.length;
  let back = -1;
  /** Each placed control's z-index (document order, then bringToFront / sendToBack). */
  const zs = new Map<string, number>();

  // Input bubbles from a control out through the containers around it: the
  // innermost host claims it for the rest of this dispatch, so a Frame
  // does not hear its children's keys, focus and presses as its own.
  let claimed: string | null = null;
  function claim(key: string): boolean {
    if (claimed === key) return false;
    claimed = key;
    queueMicrotask(() => {
      if (claimed === key) claimed = null;
    });
    return true;
  }

  function pointerInput(target: Widget, id: string, event: PointerSample): void {
    if (event.phase !== "down" && event.phase !== "up" && event.phase !== "move") return;
    if (id && !claim(`p:${event.phase}:${event.pointerId}`)) return;
    const bounds = target.measure();
    emit(id, {
      type: "pointer",
      phase: event.phase,
      button: event.button,
      buttons: event.buttons,
      shift: event.modifiers.shift,
      ctrl: event.modifiers.ctrl,
      alt: event.modifiers.alt,
      meta: event.modifiers.meta,
      x: Math.round(event.clientX - bounds.left),
      y: Math.round(event.clientY - bounds.top),
      clientX: event.clientX,
      clientY: event.clientY,
    });
  }

  // TabIndex order for the tree; z-order (document order) for paint.
  const byTab = doc.controls
    .map((spec, z) => ({ spec, z }))
    .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex || a.z - b.z);
  const parents = parentMap(doc.controls);
  const specOf = (id: string): ControlSpec | undefined =>
    controls.get(id)?.spec ?? controlById(doc, id) ?? undefined;
  /** A container's slots: its own, or — a UserControl's, which only the
   *  project knows (F15.6) — its registry type's. */
  const slotsOf = (spec: ControlSpec): string[] => {
    const own = slotNames(spec);
    return own.length ? own : (types.type(spec.type).slots ?? []).map((x) => x.name);
  };
  /** The slot code put a control in (`this.add(c, split, "b")`). */
  const slotGiven = new Map<string, string>();
  /** A container's slots now: a TabbedPane's are its live tabs (code may
   *  have built it, or changed them). */
  const liveSlots = (id: string): string[] => {
    const spec = specOf(id);
    if (!spec) return [];
    const list = controlShape(spec.type).slotList;
    const instance = controls.get(id)?.instance;
    if (!list || !instance) return slotsOf(spec);
    const value = instance.get(list);
    const fixed = controlShape(spec.type).slots.map((slot) => slot.name);
    return [
      ...fixed,
      ...(typeof value === "string" ? value.split("\n").filter((name) => name !== "") : []),
    ];
  };
  /** The slot of its container control `id` sits in (null: none). */
  const slotIn = (id: string): string | null => {
    const up = parents.get(id) ?? null;
    if (up === null) return null;
    const names = liveSlots(up);
    const wanted = slotGiven.get(id) ?? specOf(id)?.slot;
    return names.length
      ? wanted !== undefined && names.includes(wanted)
        ? wanted
        : names[0]!
      : null;
  };
  /** The frame control `id` is placed in: the form (null), its container,
   *  or its container's slot. */
  const frameKey = (id: string): string | null => {
    const up = parents.get(id) ?? null;
    const slot = slotIn(id);
    return up === null ? null : slot === null ? up : `${up}\u0000${slot}`;
  };
  const placed: [Widget, string][] = [];
  // Each Row/Column's flow box, over its own face.
  const layers = new Map<string, Widget>();
  const flows = new Map<string, FlowProps>();
  for (const spec of doc.controls) {
    const flow = flowOfControl(spec);
    if (flow) flows.set(spec.id, flow);
  }
  // A slotted child belongs to its slot's layout, even when its container
  // also flows ordinary children. DockLayout's panel and center are examples.
  const parentFlow = (id: string): FlowProps | undefined => {
    const up = parents.get(id) ?? null;
    return up !== null && slotIn(id) === null ? flows.get(up) : undefined;
  };
  // Anchors: where each placed control was, and how big its container was
  // then. Code that moves a control makes that its new resting place.
  // A control in a slot (a SplitView's pane) anchors to the slot, whose
  // size only its layout knows: `parent` is null until the slot reports it.
  const bases = new Map<string, { rect: Rect; parent: Size | null }>();
  // By frame: the form (null), a container's id, or a container's slot.
  const sizes = new Map<string | null, Size>([
    [null, { width: doc.form.width, height: doc.form.height }],
  ]);
  for (const spec of doc.controls) {
    const up = parents.get(spec.id) ?? null;
    const parent = up === null ? doc.form : controlById(doc, up)!;
    bases.set(spec.id, {
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
      parent: slotIn(spec.id) === null ? { width: parent.width, height: parent.height } : null,
    });
    if (controlShape(spec.type).container)
      sizes.set(spec.id, { width: spec.width, height: spec.height });
  }
  const formResized: ((width: number, height: number) => void)[] = [];

  /** Place a control's widget (not yet in its container): at its rect,
   *  wired for input, clipping what a container holds. */
  function hostFor(control: RunControl, z: number): Widget {
    const { spec, instance } = control;
    const kind = controlShape(spec.type);
    const flow = parentFlow(spec.id);
    const host = instance.widget.z(z);
    zs.set(spec.id, z);
    if (flow) flowHost(host, control.rect, liveModes(control));
    else placedHost(host, control.rect, liveModes(control));
    const own = flows.get(spec.id);
    if (own) {
      // A Row or Box is the flow box its controls go in; a Toolbar
      // lays them out itself.
      if (!kind.ownFlow) applyFlow(host, own);
      layers.set(spec.id, host);
    }
    // Each slot (a SplitView's pane) carries its anchored controls as its
    // layout resizes it.
    for (const name of liveSlots(spec.id)) {
      const box = instance.slot?.(name);
      box?.onResize(({ id, width, height }) => {
        if (id === box.id && width > 0 && height > 0)
          reanchor(`${spec.id}\u0000${name}`, {
            width: Math.round(width),
            height: Math.round(height),
          });
      });
    }
    route(host, {
      key: (sample) => {
        if (claim(`k:${sample.kind}:${sample.code}`)) emit(spec.id, { type: "key", sample });
      },
      focus: (focused) => {
        if (claim(`f:${focused}`)) emit(spec.id, { type: "focus", focused });
      },
      pointer: (event) => pointerInput(host, spec.id, event),
      resize: (width, height) => resized(spec.id, width, height),
    });
    // A container clips what is drawn into it.
    if (kind.container) host.overflow("hidden");
    hosts.set(spec.id, host);
    return host;
  }
  /** The widget control `id` goes in: its container's slot, its
   *  Row's/Column's flow box, its container, or the form. */
  const frameOf = (id: string): Widget => {
    const parent = parents.get(id) ?? null;
    if (parent === null) return form;
    const slot = slotIn(id);
    const box = slot === null ? null : controls.get(parent)?.instance.slot?.(slot);
    return box ?? layers.get(parent) ?? hosts.get(parent)!;
  };

  for (const { spec, z } of byTab) {
    const kind = types.type(spec.type);
    const parent = parents.get(spec.id) ?? null;
    const instance = kind.build("run", spec.props, {
      group: `wrench-${doc.form.name}-${parent ?? "form"}`,
      controlId: spec.id,
    });
    const control: RunControl = {
      spec,
      instance,
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
    };
    controls.set(spec.id, control);
    placed.push([hostFor(control, z), spec.id]);
  }
  // Every host exists before any goes into its container's (a flowing Box's
  // flow box, for their controls).
  for (const [host, id] of placed) frameOf(id).child(host);
  // Each Label's access key focuses the control after it in Tab order.
  pointLabels(types, controls.values());
  /** A container (null = the form) is now `now` big: its anchored controls
   *  follow. Their own containers then report their new size in turn. */
  function reanchor(container: string | null, now: Size): void {
    const was = sizes.get(container);
    sizes.set(container, now);
    if (!was) {
      // A slot's first size: what its controls were placed against.
      for (const [id, base] of bases)
        if (base.parent === null && frameKey(id) === container) base.parent = now;
      return;
    }
    if (was.width === now.width && was.height === now.height) return;
    if (container !== null && flows.has(container)) return;
    for (const [id, control] of controls) {
      if (frameKey(id) !== container || !hosts.has(id)) continue;
      const base = bases.get(id)!;
      if (base.parent === null) continue;
      const min = controlShape(control.spec.type).minSize;
      const rect = anchoredRect(base.rect, liveAnchors(control), base.parent, now, min);
      control.rect = rect;
      placedHost(hosts.get(id)!, rect, liveModes(control));
    }
  }
  // A Frame or Box that changes size (anchored, or grown by a Row)
  // carries its anchored controls.
  function resized(id: string, width: number, height: number): void {
    if (sizes.has(id) && !flows.has(id) && width > 0 && height > 0)
      reanchor(id, { width: Math.round(width), height: Math.round(height) });
  }
  const childHosts = (id: string) =>
    [...hosts].filter(([other]) => parents.get(other) === id).map(([, host]) => host);
  for (const spec of doc.controls)
    if (spec.props.enabled === false) for (const host of childHosts(spec.id)) host.inert(true);
  // The form's own Click/DblClick/Mouse* land only on its background: a press
  // on a control bubbles through the form box too, and is the control's.
  const own = (targetId: unknown) => targetId === form.id;
  form.onPointer((event) => {
    if (own(event.id)) pointerInput(form, "", event);
  });
  form.onClick((event) => {
    if (own(event.id)) emit("", { type: "click" });
  });
  form.onDoubleClick((event) => {
    if (own(event.id)) emit("", { type: "dblclick" });
  });
  // A printed subtree's root flows to its content's height, and the form's
  // content is all absolutely placed — printed itself it would collapse to
  // nothing. The sheet wraps the fixed-size form, so this.print() gets the
  // form at its own size.
  const sheet = new Box().flexNone().child(form);
  // What a window holds while the form shows: moved as one between windows.
  const content = new Box().flexCol().fill().children([sheet]);
  // The window's client area is the form's: when the user resizes a sizable
  // form's window, the form box follows and its anchored controls with it.
  content.onResize(({ id, width, height }) => {
    // Resize bubbles: a control's own resize is not the client area's.
    if (id !== content.id) return;
    const w = Math.round(width),
      h = Math.round(height);
    if (w <= 0 || h <= 0) return;
    form.w(w).h(h);
    reanchor(null, { width: w, height: h });
    // The flow boxes have the new size once this flushes; the form's Resize reads
    // the rectangles the toolkit just laid out, not the design-time ones.
    adoptFlow();
    for (const fn of formResized) fn(w, h);
  });
  // A UserControl's run view is embedded directly in another form, so it
  // never attaches `content` to a window. Its own surface may still grow
  // when the placing control changes size; anchored Fill children follow it.
  form.onResize(({ id, width, height }) => {
    if (id !== form.id || window !== null || width <= 0 || height <= 0) return;
    reanchor(null, { width: Math.round(width), height: Math.round(height) });
  });
  /** A flowed or hugging control's live rectangle: where the toolkit put its
   *  host, in its container's frame. Until the form is on screen there is
   *  nothing to measure, and the stored rectangle stands. */
  function adoptFlow(only?: string): void {
    for (const [id, control] of controls) {
      if (only !== undefined && id !== only) continue;
      const up = parents.get(id) ?? null;
      const modes = liveModes(control);
      const laidOut =
        parentFlow(id) !== undefined || modes.width === "hug" || modes.height === "hug";
      if (!laidOut) continue;
      const host = hosts.get(id);
      const frame = up === null ? form : hosts.get(up);
      if (!host || !frame || host.lifecycle !== "mounted" || frame.lifecycle !== "mounted")
        continue;
      let at: { left: number; top: number; width: number; height: number };
      let from: { left: number; top: number };
      try {
        at = host.measure();
        from = frame.measure();
      } catch {
        continue;
      }
      if (at.width <= 0 && at.height <= 0) continue;
      control.rect = {
        x: Math.round(at.left - from.left),
        y: Math.round(at.top - from.top),
        width: Math.max(1, Math.round(at.width)),
        height: Math.max(1, Math.round(at.height)),
      };
    }
  }
  return {
    controls,
    form,
    attach(next, options) {
      window = next;
      if (!options?.hostKeys)
        next.onKeyStroke((sample) => {
          if (window !== next) return;
          for (const fn of keys) if (fn(sample)) return { type: "consume" };
        });
      next
        .flexCol()
        .fill()
        .background(
          options?.seeThrough
            ? (colorOf(doc.form.backColor) ?? transparentColor())
            : formPaint(doc.form.backColor),
        )
        .foreground(fg())
        .child(content);
    },
    detach() {
      window?.remove(content);
      window = null;
    },
    setRect(id, rect) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control) return;
      control.rect = rect;
      const flow = parentFlow(id);
      // In a Row/Column only the size can change; the flow places it.
      if (host && flow) {
        flowHost(host, rect, liveModes(control));
        adoptFlow(id);
      } else if (host) placedHost(host, rect, liveModes(control));
      // Moved by code: its new resting place, for its anchors.
      bases.set(id, { rect, parent: sizes.get(frameKey(id)) ?? bases.get(id)!.parent });
    },
    setFlow(id) {
      const control = controls.get(id);
      const layer = layers.get(id);
      const direction = control
        ? (controlShape(control.spec.type).flow ??
          flowDirection({ flow: control.instance.get("flow") }))
        : undefined;
      if (!control || !layer || !direction) return;
      const flow = flowOf(direction, {
        gridColumns: control.instance.get("gridColumns"),
        gap: control.instance.get("gap"),
        padding: control.instance.get("padding"),
        justify: control.instance.get("justify"),
        items: control.instance.get("items"),
      });
      flows.set(id, flow);
      applyFlow(layer, flow);
      for (const [childId, child] of controls) {
        if ((parents.get(childId) ?? null) !== id || slotIn(childId) !== null) continue;
        const host = hosts.get(childId);
        if (host) flowHost(host, child.rect, liveModes(child));
      }
      adoptFlow();
    },
    setSizing(id) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control || !host) return;
      if (parentFlow(id)) flowHost(host, control.rect, liveModes(control));
      else {
        // A Fill axis stretches from where the control is now, keeping the
        // margins it has in its container at this size.
        const now = sizes.get(frameKey(id));
        if (now) bases.set(id, { rect: control.rect, parent: now });
        placedHost(host, control.rect, liveModes(control));
      }
      adoptFlow(id);
    },
    syncFlow(id) {
      adoptFlow(id);
    },
    setEnabled(id, enabled) {
      for (const host of childHosts(id)) host.inert(!enabled);
    },
    parentOf(id) {
      return parents.get(id) ?? null;
    },
    reachable(id) {
      for (let up = parents.get(id) ?? null; up !== null; up = parents.get(up) ?? null) {
        const c = controls.get(up);
        if (!c || !c.instance.widget.isVisible() || !c.instance.widget.isEnabled()) return false;
      }
      return true;
    },
    focusForm() {
      form.focus();
    },
    addControl(control, parent, slot) {
      const { spec } = control;
      if (slot !== undefined) slotGiven.set(spec.id, slot);
      else slotGiven.delete(spec.id);
      const kind = types.type(spec.type);
      controls.set(spec.id, control);
      parents.set(spec.id, parent);
      const frame = parent === null ? null : controls.get(parent);
      const size =
        slotIn(spec.id) !== null
          ? null
          : frame
            ? { width: frame.rect.width, height: frame.rect.height }
            : sizes.get(null)!;
      bases.set(spec.id, { rect: control.rect, parent: sizes.get(frameKey(spec.id)) ?? size });
      if (kind.container)
        sizes.set(spec.id, { width: control.rect.width, height: control.rect.height });
      const flow = flowOfControl({ ...spec, props: { ...spec.props, ...liveFlowProps(control) } });
      if (flow) flows.set(spec.id, flow);
      const host = hostFor(control, ++front);
      frameOf(spec.id).child(host);
      // Inside a disabled container it is as inert as the rest.
      if (frame && frame.instance.get("enabled") === false) host.inert(true);
      if (parentFlow(spec.id)) adoptFlow(spec.id);
    },
    removeControl(id) {
      const control = controls.get(id);
      if (!control) return null;
      const host = hosts.get(id);
      // The widget is the code's control: it leaves this form alive.
      if (host) {
        frameOf(id).remove(host);
        routes.delete(host);
      }
      controls.delete(id);
      hosts.delete(id);
      layers.delete(id);
      flows.delete(id);
      parents.delete(id);
      bases.delete(id);
      sizes.delete(id);
      zs.delete(id);
      return control;
    },
    setZ(id, position) {
      const z = position === 0 ? ++front : --back;
      if (hosts.has(id)) zs.set(id, z);
      hosts.get(id)?.z(z);
    },
    setFormSize(width, height) {
      form.w(width).h(height);
      // A window's body follows; a full-desktop host sets the size itself.
      if (window instanceof Window) window.setBodySize(width, height);
    },
    onFormResize(fn) {
      formResized.push(fn);
    },
    onInput(fn) {
      inputs.push(fn);
    },
    onWindowKey(fn) {
      keys.push(fn);
    },
    windowKey(sample) {
      if (!window) return false;
      for (const fn of keys) if (fn(sample)) return true;
      return false;
    },
    dispose() {
      window?.remove(content);
      window = null;
      for (const control of controls.values()) control.instance.dispose();
      content.dispose();
    },
  };
}
