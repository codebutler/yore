// Wrench run window body — one running form. UI only: the same
// `controlType(type).build("run", props)` widgets the designer shows, each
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
// A control inside a container (GroupBox, PictureBox) is placed in
// that container's widget, from its top-left: it moves, hides and clips with it,
// and a disabled container makes everything in it inert (VB6). The
// RadioButtons of one container are one native group. A Row or Column lays
// its controls out in a flow box (the toolkit's row/column layout); every
// other control stays where its anchors put it as its container — the form,
// when the user resizes its window — changes size. Input (keys,
// pointer, focus) is reported as values, once, for the innermost control it
// reached; what an input MEANS (an event, an access key, the Default button) is runtime.ts's call.

import {
  Box,
  PrintHost,
  type Widget,
  accentColor,
  foregroundColor as fg,
  transparentColor,
  windowColor as bgWindow,
  type KeyStrokeSample,
  type PrintOptions,
  type Window,
} from "../../gui/toolkit.ts";
import { colorPaintOf } from "./controls/appearance.ts";
import { controlType, type AnyControlInstance, type PropValue } from "./controls/registry.ts";
import {
  controlById,
  flowOfControl,
  parentMap,
  type ControlSpec,
  type FormDoc,
  type Rect,
  type Size,
} from "./form-model.ts";
import {
  anchoredRect,
  effectiveAnchors,
  flowOf,
  modesOf,
  realizedModes,
  type ControlModes,
  type FlowProps,
} from "./layout.ts";
import { applyFlow, flowHost, placedHost } from "./flow-host.ts";
import type { PrinterDoc } from "./print-model.ts";
import { printerPages } from "./print-view.ts";
import { pointLabels } from "./label-targets.ts";

export interface RunControl {
  /** The control as it was when Run began (or as code made it with new());
   *  `name`/`type`/`id` never change. A control made at run time has no
   *  name. */
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  /** Live geometry (Left/Top/Width/Height set from code move the host). */
  rect: Rect;
  visible: boolean;
}

/** One input on a control or the form, as values. `x`/`y` are relative to
 *  the control (or form) it landed on; `clientX`/`clientY` are the same
 *  point in the page's coordinates (what `pointChain` and `localPoint` take). */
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
  /** Files from Filer dropped on a control (or the form) that accepts them. */
  | {
      readonly type: "files";
      readonly paths: readonly string[];
      readonly clientX: number;
      readonly clientY: number;
    }
  | { readonly type: "click" }
  | { readonly type: "dblclick" };

/** The outline that follows the pointer while a control is dragged, in page
 *  coordinates. `over` says what it is over: something that takes it
 *  (accent), nothing, or a target that refused it (dim). */
export interface DragGhost {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly over: "target" | "none";
}

export interface RunView {
  readonly controls: ReadonlyMap<string, RunControl>;
  /** The form-sized box the controls sit on (the body's only child). */
  readonly form: Box;
  /** Put the content in a window (a show). */
  attach(window: Window): void;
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
  setVisible(id: string, visible: boolean): void;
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
  addControl(control: RunControl, parent: string | null): void;
  /** `b.remove()`: take a control off the form. Its instance lives on (code
   *  still holds it); only its place here goes. */
  removeControl(id: string): RunControl | null;
  /** What is under this page point, innermost first: the visible controls
   *  (topmost among siblings, then the container around it…) and "" for the
   *  form. Empty outside the form. */
  pointChain(clientX: number, clientY: number): string[];
  /** A page point relative to a control's (or, for "", the form's) top-left. */
  localPoint(id: string, clientX: number, clientY: number): { x: number; y: number };
  /** Where a control (or the form, "") is on the page, when it is on screen. */
  bounds(id: string): { left: number; top: number; width: number; height: number } | null;
  /** Show the drag ghost there, or hide it. */
  setDragGhost(ghost: DragGhost | null): void;
  /** AllowDrop: files from Filer can be dropped on the control ("" = the form). */
  setFileDrop(id: string, on: boolean): void;
  /** bringToFront (0: in front of every control) / sendToBack (1: behind them all). */
  setZ(id: string, position: 0 | 1): void;
  setFormSize(width: number, height: number): void;
  setFormBackColor(color: string | null): void;
  /** this.printForm(): the client area as it looks now. */
  printForm(options: PrintOptions): void;
  /** Printer.endDoc(): print a finished Printer document. */
  printDocument(doc: PrinterDoc, options: PrintOptions): void;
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
  const kind = controlType(control.spec.type);
  return realizedModes(
    modesOf({
      widthSizing: control.instance.get("widthSizing"),
      heightSizing: control.instance.get("heightSizing"),
    }),
    kind.container === true && !kind.flow,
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

/** A Row's or Column's flow props as the running control has them now. */
function liveFlowProps(control: RunControl): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const key of ["spacing", "padding", "justify", "align"])
    out[key] = control.instance.get(key);
  return out;
}

function formPaint(color: string | null) {
  return colorPaintOf(color) ?? bgWindow();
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

export function buildRunView(doc: FormDoc): RunView {
  let window: Window | null = null;
  // The form itself can hold the focus (never by Tab): when no control can,
  // the keys still reach Form_KeyDown, as a VB6 form with no enabled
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
    .focusStyle((style) => style.outline(transparentColor(), 0));
  form.bg(formPaint(doc.form.backColor));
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
  // innermost host claims it for the rest of this dispatch, so a GroupBox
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

  /** Files from Filer land on `target` (a control, or the form). */
  function dropTarget(target: Widget, id: string, on: boolean): void {
    target.fileDropTarget(
      on
        ? {
            dropEffect: "copy",
            onDrop: (paths, point) =>
              emit(id, { type: "files", paths, clientX: point.x, clientY: point.y }),
          }
        : null,
    );
  }

  // TabIndex order for the tree; z-order (document order) for paint.
  const byTab = doc.controls
    .map((spec, z) => ({ spec, z }))
    .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex || a.z - b.z);
  const parents = parentMap(doc.controls);
  const placed: [Box, string | null][] = [];
  // Each Row/Column's flow box, over its own face.
  const layers = new Map<string, Widget>();
  const flows = new Map<string, FlowProps>();
  for (const spec of doc.controls) {
    const flow = flowOfControl(spec);
    if (flow) flows.set(spec.id, flow);
  }
  // Anchors: where each placed control was, and how big its container was
  // then. Code that moves a control makes that its new resting place.
  const bases = new Map<string, { rect: Rect; parent: Size }>();
  const sizes = new Map<string | null, Size>([
    [null, { width: doc.form.width, height: doc.form.height }],
  ]);
  for (const spec of doc.controls) {
    const up = parents.get(spec.id) ?? null;
    const parent = up === null ? doc.form : controlById(doc, up)!;
    bases.set(spec.id, {
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
      parent: { width: parent.width, height: parent.height },
    });
    if (controlType(spec.type).container)
      sizes.set(spec.id, { width: spec.width, height: spec.height });
  }
  const formResized: ((width: number, height: number) => void)[] = [];

  /** Place a control's widget (not yet in its container): at its rect,
   *  wired for input, clipping what a container holds. */
  function hostFor(control: RunControl, z: number, parent: string | null): Widget {
    const { spec, instance } = control;
    const kind = controlType(spec.type);
    const flow = parent === null ? undefined : flows.get(parent);
    const host = instance.widget.z(z);
    zs.set(spec.id, z);
    if (flow) flowHost(host, control.rect, liveModes(control));
    else placedHost(host, control.rect, liveModes(control));
    const own = flows.get(spec.id);
    if (own) {
      // The Row's face stays behind; its controls flow in a box that fills
      // it, or sizes it when the Row Hugs.
      const layer = instance.content ?? host;
      applyFlow(layer, own);
      layers.set(spec.id, layer);
    }
    host.hidden(!control.visible);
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
    dropTarget(host, spec.id, spec.props.allowDrop === true);
    // A container clips what is drawn into it.
    if (kind.container) host.overflow("hidden");
    hosts.set(spec.id, host);
    return host;
  }
  /** The widget a control goes in: its Row's/Column's flow box, its
   *  container, or the form. */
  const frameOf = (parent: string | null): Widget =>
    parent
      ? (layers.get(parent) ?? controls.get(parent)!.instance.content ?? hosts.get(parent)!)
      : form;

  for (const { spec, z } of byTab) {
    const kind = controlType(spec.type);
    const parent = parents.get(spec.id) ?? null;
    const instance = kind.build("run", spec.props, {
      group: `wrench-${doc.form.name}-${parent ?? "form"}`,
      name: spec.name || kind.label,
    });
    const control: RunControl = {
      spec,
      instance,
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
      visible: spec.props.visible !== false,
    };
    controls.set(spec.id, control);
    placed.push([hostFor(control, z, parent), parent]);
  }
  // Every host exists before any goes into its container's (a Row's or
  // Column's flow box, for their controls).
  for (const [host, parent] of placed) frameOf(parent).child(host);
  // Each Label's access key focuses the control after it in Tab order.
  pointLabels(controls.values());
  /** A container (null = the form) is now `now` big: its anchored controls
   *  follow. Their own containers then report their new size in turn. */
  function reanchor(container: string | null, now: Size): void {
    const was = sizes.get(container);
    sizes.set(container, now);
    if (!was || (was.width === now.width && was.height === now.height)) return;
    if (container !== null && flows.has(container)) return;
    for (const [id, control] of controls) {
      if ((parents.get(id) ?? null) !== container || !hosts.has(id)) continue;
      const base = bases.get(id)!;
      const min = controlType(control.spec.type).minSize;
      const rect = anchoredRect(base.rect, liveAnchors(control), base.parent, now, min);
      control.rect = rect;
      placedHost(hosts.get(id)!, rect, liveModes(control));
    }
  }
  // A GroupBox/PictureBox that changes size (anchored, or grown by a Row)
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
  if (doc.form.allowDrop) dropTarget(form, "", true);
  // What follows the pointer while a control is dragged: over every control,
  // never in the pointer's way (the drop is hit-tested under it).
  const ghost = new Box().absolute().z(1_000_000).noPointer().hidden(true).boxBorder();
  form.child(ghost);
  function measured(
    widget: Widget,
  ): { left: number; top: number; width: number; height: number } | null {
    if (widget.lifecycle !== "mounted") return null;
    try {
      return widget.measure();
    } catch {
      return null;
    }
  }
  const inside = (
    r: { left: number; top: number; width: number; height: number } | null,
    x: number,
    y: number,
  ) => r !== null && x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height;
  // PrintForm prints `sheet`, not the form: a printed subtree's root flows to
  // its content's height, and the form's content is all absolutely placed —
  // printed itself it would collapse to nothing. The sheet wraps the
  // fixed-size form, so the page gets the form at its own size.
  const sheet = new Box().flexNone().child(form);
  // The Printer's pages print from here and never show.
  const printHost = new PrintHost();
  // What a window holds while the form shows: moved as one between windows.
  const content = new Box().flexCol().fill().children([sheet, printHost]);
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
    // The flow boxes have the new size once this flushes; Form_Resize reads
    // the rectangles the toolkit just laid out, not the design-time ones.
    adoptFlow();
    for (const fn of formResized) fn(w, h);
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
        (up !== null && flows.has(up)) || modes.width === "hug" || modes.height === "hug";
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
    attach(next) {
      window = next;
      next.onKeyStroke((sample) => {
        if (window !== next) return;
        for (const fn of keys) if (fn(sample)) return { type: "consume" };
      });
      next.flexCol().fill().bg(bgWindow()).color(fg()).child(content);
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
      const up = parents.get(id) ?? null;
      const flow = up === null ? undefined : flows.get(up);
      // In a Row/Column only the size can change; the flow places it.
      if (host && flow) {
        flowHost(host, rect, liveModes(control));
        adoptFlow(id);
      } else if (host) placedHost(host, rect, liveModes(control));
      // Moved by code: its new resting place, for its anchors.
      bases.set(id, { rect, parent: sizes.get(up) ?? bases.get(id)!.parent });
    },
    setFlow(id) {
      const control = controls.get(id);
      const layer = layers.get(id);
      const direction = control ? controlType(control.spec.type).flow : undefined;
      if (!control || !layer || !direction) return;
      const flow = flowOf(direction, {
        spacing: control.instance.get("spacing"),
        padding: control.instance.get("padding"),
        justify: control.instance.get("justify"),
        align: control.instance.get("align"),
      });
      flows.set(id, flow);
      applyFlow(layer, flow);
      for (const [childId, child] of controls) {
        if ((parents.get(childId) ?? null) !== id) continue;
        const host = hosts.get(childId);
        if (host) flowHost(host, child.rect, liveModes(child));
      }
      adoptFlow();
    },
    setSizing(id) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control || !host) return;
      const up = parents.get(id) ?? null;
      if (up !== null && flows.has(up)) flowHost(host, control.rect, liveModes(control));
      else {
        // A Fill axis stretches from where the control is now, keeping the
        // margins it has in its container at this size.
        const now = sizes.get(up);
        if (now) bases.set(id, { rect: control.rect, parent: now });
        placedHost(host, control.rect, liveModes(control));
      }
      adoptFlow(id);
    },
    syncFlow(id) {
      adoptFlow(id);
    },
    setVisible(id, visible) {
      const control = controls.get(id);
      if (!control) return;
      control.visible = visible;
      hosts.get(id)?.hidden(!visible);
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
        if (!c || !c.visible || c.instance.get("enabled") === false) return false;
      }
      return true;
    },
    focusForm() {
      form.focus();
    },
    addControl(control, parent) {
      const { spec } = control;
      const kind = controlType(spec.type);
      controls.set(spec.id, control);
      parents.set(spec.id, parent);
      const frame = parent === null ? null : controls.get(parent);
      const size = frame
        ? { width: frame.rect.width, height: frame.rect.height }
        : sizes.get(null)!;
      bases.set(spec.id, { rect: control.rect, parent: sizes.get(parent) ?? size });
      if (kind.container)
        sizes.set(spec.id, { width: control.rect.width, height: control.rect.height });
      const flow = flowOfControl({ ...spec, props: { ...spec.props, ...liveFlowProps(control) } });
      if (flow) flows.set(spec.id, flow);
      const host = hostFor(control, ++front, parent);
      frameOf(parent).child(host);
      // Inside a disabled container it is as inert as the rest.
      if (frame && frame.instance.get("enabled") === false) host.inert(true);
      if (parent !== null && flows.has(parent)) adoptFlow(spec.id);
    },
    removeControl(id) {
      const control = controls.get(id);
      if (!control) return null;
      controls.delete(id);
      const host = hosts.get(id);
      // The widget is the code's control: it leaves this form alive.
      if (host) {
        frameOf(parents.get(id) ?? null).remove(host);
        routes.delete(host);
      }
      hosts.delete(id);
      layers.delete(id);
      flows.delete(id);
      parents.delete(id);
      bases.delete(id);
      sizes.delete(id);
      zs.delete(id);
      return control;
    },
    pointChain(clientX, clientY) {
      if (!inside(measured(form), clientX, clientY)) return [];
      // Down from the form: the topmost sibling under the point, then into it
      // when it is a container.
      const chain = [""];
      let within: string | null = null;
      for (;;) {
        let best: string | null = null;
        for (const id of controls.keys()) {
          if ((parents.get(id) ?? null) !== within || !hosts.has(id)) continue;
          if (!controls.get(id)!.visible) continue;
          if (!inside(measured(hosts.get(id)!), clientX, clientY)) continue;
          if (best === null || zs.get(id)! > zs.get(best)!) best = id;
        }
        if (best === null) return chain;
        chain.unshift(best);
        if (!controlType(controls.get(best)!.spec.type).container) return chain;
        within = best;
      }
    },
    localPoint(id, clientX, clientY) {
      const r = measured(id === "" ? form : (hosts.get(id) ?? form));
      return {
        x: Math.round(clientX - (r?.left ?? 0)),
        y: Math.round(clientY - (r?.top ?? 0)),
      };
    },
    bounds(id) {
      const target = id === "" ? form : hosts.get(id);
      return target ? measured(target) : null;
    },
    setDragGhost(next) {
      const at = measured(form);
      if (!next || !at) {
        ghost.hidden(true);
        return;
      }
      ghost
        .left(Math.round(next.left - at.left))
        .top(Math.round(next.top - at.top))
        .w(next.width)
        .h(next.height)
        // Accent over something that takes it; dim otherwise.
        .border(next.over === "target" ? accentColor(0.9) : fg(0.45), 2, "dashed")
        .hidden(false);
    },
    setFileDrop(id, on) {
      const target = id === "" ? form : hosts.get(id);
      if (target) dropTarget(target, id, on);
    },
    setZ(id, position) {
      const z = position === 0 ? ++front : --back;
      if (hosts.has(id)) zs.set(id, z);
      hosts.get(id)?.z(z);
    },
    setFormSize(width, height) {
      form.w(width).h(height);
      window?.setBodySize(width, height);
    },
    setFormBackColor(color) {
      form.bg(formPaint(color));
    },
    printForm(options) {
      sheet.print(options);
    },
    printDocument(doc, options) {
      printHost.printContent(printerPages(doc), {
        ...options,
        orientation: doc.orientation,
        margin: doc.margin,
      });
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
    dispose() {
      window?.remove(content);
      window = null;
      for (const control of controls.values()) control.instance.dispose();
      content.dispose();
    },
  };
}
