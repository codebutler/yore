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
// RadioButtons of one container are one native group. Input (keys,
// pointer, focus) is reported as values, once, for the innermost control it
// reached; what an input MEANS (an event, an access key, the Default button) is runtime.ts's call.

import {
  Box,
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
import { parentMap, type ControlSpec, type FormDoc, type Rect } from "./form-model.ts";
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
 *  the control (or form) it landed on. */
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
    }
  | { readonly type: "click" }
  | { readonly type: "dblclick" };

export interface RunView {
  readonly controls: ReadonlyMap<string, RunControl>;
  /** The form-sized box the controls sit on (the body's only child). */
  readonly form: Box;
  /** Put the content in a window (a show). */
  attach(window: Window): void;
  /** Take the content out of its window, keeping it alive (a hide). */
  detach(): void;
  setRect(id: string, rect: Rect): void;
  setVisible(id: string, visible: boolean): void;
  /** Enabled changed: a container's contents follow it (inert when off). */
  setEnabled(id: string, enabled: boolean): void;
  /** The container a control sits in (null = the form). */
  parentOf(id: string): string | null;
  /** Whether every container around the control is visible and enabled. */
  reachable(id: string): boolean;
  /** Give the form itself the focus (no control can take it). */
  focusForm(): void;
  /** zOrder: 0 in front of every control, 1 behind them all. */
  setZ(id: string, position: 0 | 1): void;
  setFormSize(width: number, height: number): void;
  setFormBackColor(color: string | null): void;
  /** Me.printForm(): the client area as it looks now. */
  printForm(options: PrintOptions): void;
  /** Printer.endDoc(): print a finished Printer document. */
  printDocument(doc: PrinterDoc, options: PrintOptions): void;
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
      });
    });
  }

  // TabIndex order for the tree; z-order (document order) for paint.
  const byTab = doc.controls
    .map((spec, z) => ({ spec, z }))
    .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex || a.z - b.z);
  const parents = parentMap(doc.controls);
  const placed: [Box, string | null][] = [];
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
    const host = new Box()
      .absolute()
      .left(spec.x)
      .top(spec.y)
      .w(spec.width)
      .h(spec.height)
      .z(z)
      .child(instance.widget);
    host.hidden(!visible);
    host.onKeyStroke((sample) => {
      if (claim(`k:${sample.kind}:${sample.code}`)) emit(spec.id, { type: "key", sample });
    });
    host.onFocusChange((focused) => {
      if (claim(`f:${focused}`)) emit(spec.id, { type: "focus", focused });
    });
    wire(host, spec.id, () => true);
    // A container clips what is drawn into it.
    if (kind.container) host.overflow("hidden");
    hosts.set(spec.id, host);
    placed.push([host, parent]);
  }
  // Every host exists before any goes into its container's.
  for (const [host, parent] of placed) (parent ? hosts.get(parent)! : form).child(host);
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
  // PrintForm prints `sheet`, not the form: a printed subtree's root flows to
  // its content's height, and the form's content is all absolutely placed —
  // printed itself it would collapse to nothing. The sheet wraps the
  // fixed-size form, so the page gets the form at its own size.
  const sheet = new Box().flexNone().child(form);
  // The Printer's pages print from here and never show.
  const printHost = new PrintHost();
  // What a window holds while the form shows: moved as one between windows.
  const content = new Box().flexCol().fill().children([sheet, printHost]);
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
      host?.left(rect.x).top(rect.y).w(rect.width).h(rect.height);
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
    setZ(id, position) {
      hosts.get(id)?.z(position === 0 ? ++front : --back);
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
