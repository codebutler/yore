// Wrench run window body — the running form. UI only: the same
// `controlType(type).build("run", props)` widgets the designer shows, placed
// absolutely at their stored rectangles on a form-sized box, in z-order.
// The window is mounted by runtime.ts with contentWidth/contentHeight equal to
// the form's client size, so the box below fills the body exactly.

import {
  Box,
  foregroundColor as fg,
  hexColor,
  windowColor as bgWindow,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import { controlType, type ControlInstance } from "./controls/registry.ts";
import type { ControlSpec, FormDoc, Rect } from "./form-model.ts";

export interface RunControl {
  /** The control as it was when Run began; `name`/`type`/`id` never change. */
  readonly spec: ControlSpec;
  readonly instance: ControlInstance;
  /** Live geometry (Left/Top/Width/Height set from code move the host). */
  rect: Rect;
  visible: boolean;
}

export interface RunView {
  readonly controls: ReadonlyMap<string, RunControl>;
  /** The form-sized box the controls sit on (the body's only child). */
  readonly form: Box;
  setRect(id: string, rect: Rect): void;
  setVisible(id: string, visible: boolean): void;
  setFormSize(width: number, height: number): void;
  setFormBackColor(color: string | null): void;
  dispose(): void;
}

function formPaint(color: string | null) {
  return color && HEX_COLOR.test(color) ? hexColor(color) : bgWindow();
}

export function buildRunView(window: Window, doc: FormDoc): RunView {
  const form = new Box().relative().flexNone().w(doc.form.width).h(doc.form.height).clip();
  form.bg(formPaint(doc.form.backColor));
  const hosts = new Map<string, Box>();
  const controls = new Map<string, RunControl>();
  for (const spec of doc.controls) {
    const instance = controlType(spec.type).build("run", spec.props);
    const host = new Box()
      .absolute()
      .left(spec.x)
      .top(spec.y)
      .w(spec.width)
      .h(spec.height)
      .child(instance.widget);
    const visible = spec.props.visible !== false;
    host.hidden(!visible);
    hosts.set(spec.id, host);
    controls.set(spec.id, {
      spec,
      instance,
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
      visible,
    });
    form.child(host);
  }
  window.flexCol().fill().bg(bgWindow()).color(fg()).child(form);
  return {
    controls,
    form,
    setRect(id, rect) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control || !host) return;
      control.rect = rect;
      host.left(rect.x).top(rect.y).w(rect.width).h(rect.height);
    },
    setVisible(id, visible) {
      const control = controls.get(id);
      if (!control) return;
      control.visible = visible;
      hosts.get(id)?.hidden(!visible);
    },
    setFormSize(width, height) {
      form.w(width).h(height);
      window.setBodySize(width, height);
    },
    setFormBackColor(color) {
      form.bg(formPaint(color));
    },
    dispose() {
      for (const control of controls.values()) control.instance.dispose();
    },
  };
}
