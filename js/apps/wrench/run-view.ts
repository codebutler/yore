// Wrench run window body — one running form. UI only: the same
// `controlType(type).build("run", props)` widgets the designer shows, placed
// absolutely at their stored rectangles on a form-sized box. The content is
// built when the form LOADS and lives until it unloads; a window is attached
// only while the form shows (runtime.ts mounts one with contentWidth/
// contentHeight equal to the form's client size, so the box fills the body
// exactly). Hiding detaches the content and drops the window, so the next
// show — modal or not — gets a fresh window around the same live controls.
//
// Order: hosts are added in TabIndex order, so Tab walks the controls the way
// the designer numbered them, and each host's z-index carries the z-order
// (the document's control order) — the two no longer fight over DOM order.
// Components (Timer, CommonDialog) are built for their values but never
// placed. A control inside a container (GroupBox, PictureBox) is placed in
// that container's host, in its frame: it moves, hides and clips with it,
// and a disabled container makes everything in it inert (VB6). The
// RadioButtons of one container are one native group. A Row or Column lays
// its controls out in a flow box (the toolkit's row/column layout); every
// other control stays where its anchors put it as its container — the form,
// when the user resizes its window — changes size. Input (keys,
// pointer, focus) is reported as values, once, for the innermost control it
// reached; what an input MEANS (an event, an access key, the Default button) is runtime.ts's call.

import {
  Box,
  Image,
  PrintHost,
  foregroundColor as fg,
  hexColor,
  transparentColor,
  windowColor as bgWindow,
  type KeyStrokeSample,
  type PrintOptions,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import { controlType, type ControlInstance } from "./controls/registry.ts";
import {
  controlById,
  flowOfControl,
  parentMap,
  type ControlSpec,
  type FormDoc,
  type Rect,
  type Size,
} from "./form-model.ts";
import { anchoredRect, flowOf, parseAnchor, type FlowProps } from "./layout.ts";
import { applyFlow, flowHost, flowLayer } from "./flow-host.ts";
import type { PrinterDoc } from "./print-model.ts";
import { printerPages } from "./print-view.ts";

export interface RunControl {
  /** The control as it was when Run began; `name`/`type`/`id` never change. */
  readonly spec: ControlSpec;
  readonly instance: ControlInstance;
  /** Live geometry (Left/Top/Width/Height set from code move the host). */
  rect: Rect;
  visible: boolean;
}

/** One input on a control or the form, as values. `x`/`y` are relative to
 *  the control (or form) it landed on; `clientX`/`clientY` are the same
 *  point in the page's coordinates (what `hitTest` and `localPoint` take). */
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
      readonly x: number;
      readonly y: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  /** A press-and-drag on a control whose DragMode is Automatic (the pointer
   *  is captured by the control until it is released). */
  | {
      readonly type: "drag";
      readonly phase: "start" | "move" | "end" | "cancel";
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

/** What follows the pointer while a control is dragged, in page coordinates:
 *  an outline of the control, or its DragIcon (a picture path). */
export interface DragGhost {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly icon: string;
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
  /** Copy a flowed control's laid-out rectangle into `rect` (a no-op until it is on screen). */
  syncFlow(id?: string): void;
  setVisible(id: string, visible: boolean): void;
  /** Enabled changed: a container's contents follow it (inert when off). */
  setEnabled(id: string, enabled: boolean): void;
  /** The container a control sits in (null = the form). */
  parentOf(id: string): string | null;
  /** Whether every container around the control is visible and enabled. */
  reachable(id: string): boolean;
  /** Give the form itself the focus (no control can take it). */
  focusForm(): void;
  /** The control a drop at this page point lands on: the innermost visible
   *  one (topmost among siblings) that can take drops, "" for the form's
   *  own background, null outside the form. */
  hitTest(clientX: number, clientY: number): string | null;
  /** A page point relative to a control's (or, for "", the form's) top-left. */
  localPoint(id: string, clientX: number, clientY: number): { x: number; y: number };
  /** Where a control (or the form, "") is on the page, when it is on screen. */
  bounds(id: string): { left: number; top: number; width: number; height: number } | null;
  /** Show the drag ghost there, or hide it. */
  setDragGhost(ghost: DragGhost | null): void;
  /** DragMode Automatic: pressing the control starts a drag ("drag" input). */
  setAutoDrag(id: string, on: boolean): void;
  /** AcceptFiles: files from Filer can be dropped on the control ("" = the form). */
  setAcceptFiles(id: string, on: boolean): void;
  /** zOrder: 0 in front of every control, 1 behind them all. */
  setZ(id: string, position: 0 | 1): void;
  setFormSize(width: number, height: number): void;
  setFormBackColor(color: string | null): void;
  /** Me.printForm(): the client area as it looks now. */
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

function formPaint(color: string | null) {
  return color && HEX_COLOR.test(color) ? hexColor(color) : bgWindow();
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
    // Its own stacking context: zOrder(1) gives a control a negative z-index,
    // which must stay above the form's background.
    .z(0)
    .tabIndex(-1)
    .focusStyle((style) => style.outline(transparentColor(), 0));
  form.bg(formPaint(doc.form.backColor));
  const hosts = new Map<string, Box>();
  const controls = new Map<string, RunControl>();
  const inputs: ((id: string, input: RunInput) => void)[] = [];
  const keys: ((sample: KeyStrokeSample) => boolean)[] = [];
  const emit = (id: string, input: RunInput) => {
    for (const fn of inputs) fn(id, input);
  };
  let front = doc.controls.length;
  let back = -1;
  /** Each placed control's z-index (document order, then zOrder calls). */
  const zs = new Map<string, number>();
  /** Controls with DragMode Automatic, and the hosts that report drags. */
  const autoDrag = new Set<string>();
  const dragWired = new Set<string>();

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

  function wire(target: Box, id: string, own: (targetId: unknown) => boolean): void {
    target.onPointer((event) => {
      if (event.phase !== "down" && event.phase !== "up" && event.phase !== "move") return;
      if (!own(event.id)) return;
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
        x: Math.round(event.clientX - bounds.left),
        y: Math.round(event.clientY - bounds.top),
        clientX: event.clientX,
        clientY: event.clientY,
      });
    });
  }

  /** Files from Filer land on `target` (a control's host, or the form). */
  function dropTarget(target: Box, id: string, on: boolean): void {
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
  const layers = new Map<string, Box>();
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

  for (const { spec, z } of byTab) {
    const kind = controlType(spec.type);
    const parent = parents.get(spec.id) ?? null;
    const instance = kind.build("run", spec.props, {
      group: `wrench-${doc.form.name}-${parent ?? "form"}`,
    });
    const visible = spec.props.visible !== false;
    controls.set(spec.id, {
      spec,
      instance,
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
      visible,
    });
    if (!kind.visual) continue;
    const flow = parent === null ? undefined : flows.get(parent);
    const host = new Box().z(z).child(instance.widget);
    zs.set(spec.id, z);
    if (flow) flowHost(host, spec, spec.props, flow);
    else host.absolute().left(spec.x).top(spec.y).w(spec.width).h(spec.height);
    const own = flows.get(spec.id);
    if (own) {
      const layer = flowLayer(own);
      layers.set(spec.id, layer);
      host.child(layer);
    }
    host.hidden(!visible);
    host.onKeyStroke((sample) => {
      if (claim(`k:${sample.kind}:${sample.code}`)) emit(spec.id, { type: "key", sample });
    });
    host.onFocusChange((focused) => {
      if (claim(`f:${focused}`)) emit(spec.id, { type: "focus", focused });
    });
    wire(host, spec.id, () => true);
    if (spec.props.acceptFiles === true) dropTarget(host, spec.id, true);
    // A container clips what is drawn into it.
    if (kind.container) host.overflow("hidden");
    hosts.set(spec.id, host);
    placed.push([host, parent]);
  }
  // Every host exists before any goes into its container's (a Row's or
  // Column's flow box, for their controls).
  for (const [host, parent] of placed)
    (parent ? (layers.get(parent) ?? hosts.get(parent)!) : form).child(host);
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
      const rect = anchoredRect(
        base.rect,
        parseAnchor(control.spec.props.anchor ?? null),
        base.parent,
        now,
        min,
      );
      control.rect = rect;
      hosts.get(id)!.left(rect.x).top(rect.y).w(rect.width).h(rect.height);
    }
  }
  // A GroupBox/PictureBox that changes size (anchored, or grown by a Row)
  // carries its anchored controls.
  for (const [id, host] of hosts)
    if (sizes.has(id) && !flows.has(id))
      host.onResize(({ width, height }) => {
        if (width > 0 && height > 0)
          reanchor(id, { width: Math.round(width), height: Math.round(height) });
      });
  const childHosts = (id: string) =>
    [...hosts].filter(([other]) => parents.get(other) === id).map(([, host]) => host);
  for (const spec of doc.controls)
    if (spec.props.enabled === false) for (const host of childHosts(spec.id)) host.inert(true);
  // The form's own Click/DblClick/Mouse* land only on its background: a press
  // on a control bubbles through the form box too, and is the control's.
  const own = (targetId: unknown) => targetId === form.id;
  wire(form, "", own);
  form.onClick((event) => {
    if (own(event.id)) emit("", { type: "click" });
  });
  form.onDoubleClick((event) => {
    if (own(event.id)) emit("", { type: "dblclick" });
  });
  if (doc.form.acceptFiles) dropTarget(form, "", true);
  // What follows the pointer while a control is dragged: over every control,
  // never in the pointer's way (the drop is hit-tested under it).
  const ghostIcon = new Image().fill().fit("contain");
  const ghost = new Box().absolute().z(1_000_000).noPointer().hidden(true).child(ghostIcon);
  form.child(ghost);
  let ghostPath: string | null = null;
  let ghostLoad = 0;
  function showIcon(path: string): void {
    if (path === ghostPath) return;
    ghostPath = path;
    const at = ++ghostLoad;
    ghostIcon.source(null);
    if (!path) return;
    void import("../../vfs/index.ts")
      .then((vfs) => vfs.readURL(path))
      .then((url) => {
        if (at === ghostLoad) ghostIcon.source(url ?? null);
      })
      .catch(() => undefined);
  }
  function measured(
    widget: Box,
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
  /** A control a drop can land on: shown, with the drag events (not a Shape
   *  or Line, which a drop passes through as VB6's windowless ones do). */
  function droppable(id: string): boolean {
    const c = controls.get(id);
    return (
      !!c &&
      c.visible &&
      hosts.has(id) &&
      controlType(c.spec.type).events.some((e) => e.name === "DragDrop")
    );
  }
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
  content.onResize(({ width, height }) => {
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
  /** A flowed control's live rectangle: where the toolkit put its host, in
   *  its container's frame. Until the form is on screen there is nothing to
   *  measure, and the stored rectangle stands. */
  function adoptFlow(only?: string): void {
    for (const [id, control] of controls) {
      if (only !== undefined && id !== only) continue;
      const up = parents.get(id) ?? null;
      if (up === null || !flows.has(up)) continue;
      const host = hosts.get(id);
      const frame = hosts.get(up);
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
        flowHost(host, rect, control.spec.props, flow);
        adoptFlow(id);
      } else host?.left(rect.x).top(rect.y).w(rect.width).h(rect.height);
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
        if (host) flowHost(host, child.rect, child.spec.props, flow);
      }
      adoptFlow();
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
    hitTest(clientX, clientY) {
      if (!inside(measured(form), clientX, clientY)) return null;
      // Down from the form: the topmost sibling under the point, then into it
      // when it is a container.
      let found = "";
      let within: string | null = null;
      for (;;) {
        let best: string | null = null;
        for (const id of controls.keys()) {
          if ((parents.get(id) ?? null) !== within || !hosts.has(id)) continue;
          if (!controls.get(id)!.visible) continue;
          if (!inside(measured(hosts.get(id)!), clientX, clientY)) continue;
          if (best === null || zs.get(id)! > zs.get(best)!) best = id;
        }
        if (best === null) return found;
        // A Shape or Line is not a target, and nothing sits inside it.
        if (droppable(best)) found = best;
        if (!controlType(controls.get(best)!.spec.type).container) return found;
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
      showIcon(next.icon);
      ghost
        .left(Math.round(next.left - at.left))
        .top(Math.round(next.top - at.top))
        .w(next.width)
        .h(next.height)
        .boxBorder()
        // An outline when there is no DragIcon (VB6's grey drag rectangle).
        .border(fg(next.icon ? 0 : 0.8), 2, "dashed")
        .hidden(false);
    },
    setAutoDrag(id, on) {
      const host = hosts.get(id);
      if (!host) return;
      if (on) autoDrag.add(id);
      else autoDrag.delete(id);
      // Wired once, the first time the control goes Automatic; the handler
      // then checks the live DragMode (switched back to Manual, it ignores
      // the press and the control keeps its own mouse behaviour).
      if (!on || dragWired.has(id)) return;
      dragWired.add(id);
      host.onDrag((event) => {
        if (!autoDrag.has(id)) return { type: "ignored" };
        emit(id, {
          type: "drag",
          phase: event.phase,
          clientX: event.clientX,
          clientY: event.clientY,
        });
        // No focus or text selection from the press that starts it.
        return event.phase === "start" ? { type: "prevent-default" } : { type: "consume" };
      });
    },
    setAcceptFiles(id, on) {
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
