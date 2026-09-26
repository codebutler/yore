// The ControlInstance every control module returns: a values record, event
// handlers by name, and one `paint` that re-applies the values to the
// widget. A control module supplies the widget and its paint; this supplies
// the bookkeeping.
//
// At run time the USER changes values too (typing, ticking, picking a list
// row, dragging a slider). A control's `wire` reports those as `changes` on
// the event it fires; they are written to the values record WITHOUT a
// repaint (the widget already shows them — repainting a field on each
// keystroke would echo into it), so `get` reads the live value.

import type { KeyStrokeSample, Widget } from "../../../gui/toolkit.ts";
import type { ClassDesc } from "../../bindings/define.ts";
import type { ControlInstance, ControlMembers, PropValue } from "./types.ts";

/** What a control's `wire` may hand back: its click action (access keys,
 *  the Default/Cancel buttons), the widget that takes the focus when it is
 *  not the outer one (TextBox's field inside its host), and the class's own
 *  host members. */
export interface ControlHooks<D extends ClassDesc> {
  activate?(): void;
  press?(): void;
  focusTarget?(): Widget | null;
  /** A held key (M1.7): what the control does with it, and doing it. */
  keyDefault?(sample: KeyStrokeSample): "replay" | "native" | "none";
  applyKey?(sample: KeyStrokeSample): void;
  members?: ControlMembers<D>;
}

export type ControlFire = (event: string, changes?: Record<string, PropValue>) => void;

/** A control's stored values, as its own members read and write them. */
export interface ControlStore {
  get(key: string): PropValue;
  /** Set and repaint. */
  set(changes: Record<string, PropValue>): void;
  /** Record live values the control learned on its own (a FileList's
   *  selection once its folder has been read) — no event, no repaint. */
  write(changes: Record<string, PropValue>): void;
}

export function controlInstance<D extends ClassDesc>(
  widget: Widget,
  props: Readonly<Record<string, PropValue>>,
  paint: (values: Readonly<Record<string, PropValue>>) => void,
  wire?: (fire: ControlFire, store: ControlStore) => ControlHooks<D> | void,
): ControlInstance<D> {
  const values: Record<string, PropValue> = { ...props };
  const handlers = new Map<string, () => void>();
  const store: ControlStore = {
    get: (key) => values[key] ?? null,
    set: (changes) => {
      Object.assign(values, changes);
      paint(values);
    },
    write: (changes) => Object.assign(values, changes),
  };
  const hooks =
    wire?.((event, changes) => {
      if (changes) Object.assign(values, changes);
      handlers.get(event)?.();
    }, store) ?? {};
  paint(values);
  return {
    widget,
    set: (key, value) => {
      if (values[key] === value) return;
      values[key] = value;
      paint(values);
    },
    get: (key) => values[key] ?? null,
    on: (event, fire) => {
      handlers.set(event, fire);
    },
    focus: () => {
      (hooks.focusTarget?.() ?? widget).focus();
    },
    focusTarget: () => hooks.focusTarget?.() ?? widget,
    activate: () => hooks.activate?.(),
    press: () => (hooks.press ?? hooks.activate)?.(),
    ...(hooks.keyDefault ? { keyDefault: hooks.keyDefault } : {}),
    ...(hooks.applyKey ? { applyKey: hooks.applyKey } : {}),
    ...(hooks.members ? { members: hooks.members } : {}),
    dispose: () => widget.dispose(),
  };
}

/** Whether a key presses a button-like control: Space, and Enter too when
 *  `enter` (a Button). No modifier held. */
export function pressKey(sample: KeyStrokeSample, enter: boolean): boolean {
  if (sample.ctrl || sample.meta || sample.alt) return false;
  return sample.key === " " || (enter && sample.key === "Enter");
}

/** Opacity for a control with NO native disabled look (Label, ListBox,
 *  GroupBox, ProgressBar): half when disabled. Controls that have one
 *  (Button, TextBox, sliders…) set no opacity at all — an inline 1 would
 *  override their disabled style. Run-time Visible is the host's job
 *  (run-view hides the control), not an opacity. */
export function dimmed(values: Readonly<Record<string, PropValue>>): number {
  return values.enabled === false ? 0.5 : 1;
}

/** A `list` prop's items: one per non-final line, sorted when asked. */
export function listItems(value: PropValue, sorted: PropValue): string[] {
  const text = typeof value === "string" ? value : "";
  const items = text === "" ? [] : text.split("\n");
  return sorted === true ? [...items].sort((a, b) => a.localeCompare(b)) : items;
}
