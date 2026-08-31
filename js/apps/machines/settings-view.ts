// settings-view.ts — the per-VM "Settings" sheet: General (rename) +
// System (the backend-declared hardware knobs, one Select per
// SettingsField) with a Cancel/OK footer. Pure toolkit UI, mounted by
// index.ts as a sheet attached to the manager window (same
// mountToolkitWindow shape as gallery-view.ts). The view never interprets
// a config key — the field list (keys, labels, allowed values) comes
// straight from the backend's `settingsFields` declaration, and OK hands
// the picked values back verbatim for index.ts to normalize + persist.

import {
  RWindow as Window,
  RBox as Box,
  RSpan as Span,
  RIcon as Icon,
  RButton as Button,
  RInput as Input,
  RSelect as Select,
  RCheckbox as Checkbox,
  RFormRow as FormRow,
  RPanel as Panel,
  rForeground as fg,
  rWindow as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import { signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { fmtMem } from "./store.ts";

/** An override value — a memory/enum number, an enum string, or a toggle. */
export type SettingValue = number | string | boolean;

/** A backend SettingsField (backend-types.ts) as index.ts hands it over — a
 *  discriminated union over `kind`. `default` is the profile's effective
 *  default (index.ts normalizes the picks against it before storing). */
export type SettingsFieldSpec =
  | { kind: "bytes"; key: string; label: string; default: number; choices: number[] }
  | {
      kind: "choice";
      key: string;
      label: string;
      default: number | string;
      options: { value: number | string; label: string }[];
    }
  | { kind: "toggle"; key: string; label: string; default: boolean };

export interface SettingsResult {
  name: string;
  /** field key -> picked value, for EVERY field (defaults included) —
   *  index.ts normalizes against the profile defaults before storing. */
  values: Record<string, SettingValue>;
}

export interface SettingsViewHandle {
  root: Window;
  dispose(): void;
}

export interface SettingsViewOpts {
  vmName: string;
  fields: SettingsFieldSpec[];
  /** field key -> current effective value (existing override or profile default). */
  initial: Record<string, SettingValue>;
  onCancel: () => void;
  onOk: (result: SettingsResult) => void;
  /** Discard persistent hard-disk overlay + RAM snapshot (powered-off only). */
  onResetDisk?: () => void;
}

// The same section frame as the manager's details pane (view.ts's
// detailSection): fg-bordered Panel with an icon+title header band.
function section(icon: string, title: string, body: Box): Panel {
  return new Panel()
    .gap(0)
    .padX(0)
    .padY(0)
    .border(fg(0.15))
    .rounded(3)
    .clip()
    .bg(bgWindow())
    .headerBand([new Icon(icon).w(16).h(16), new Span(title)])
    .child(body);
}

function settingsView(
  chrome: WindowChrome,
  opts: SettingsViewOpts,
): Omit<SettingsViewHandle, "dispose"> {
  const LABEL_W = 110;

  // ── General: rename ──
  const nameInput = new Input().value(opts.vmName).maxLen(80);
  const generalBody = new Box()
    .flexCol()
    .padX(10)
    .padY(8)
    .child(new FormRow("Name", nameInput, { labelWidth: LABEL_W }));

  // ── System: one control per backend-declared field, by kind. Each field
  // registers a reader closure returning its current SettingValue; the view
  // never interprets the key, only its declared kind. ──
  const readers = new Map<string, () => SettingValue>();
  const systemBody = new Box().flexCol().gap(6).padX(10).padY(8);
  for (const field of opts.fields) {
    if (field.kind === "toggle") {
      const cur = Boolean(opts.initial[field.key] ?? field.default);
      const box = new Checkbox().checked(cur);
      readers.set(field.key, () => box.isChecked());
      systemBody.child(new FormRow(field.label, box, { labelWidth: LABEL_W }));
      continue;
    }
    if (field.kind === "choice") {
      const cur = opts.initial[field.key] ?? field.default;
      const entries = field.options.map((o) => ({
        value: String(o.value),
        label: o.label,
      }));
      const value = signal<string>(String(cur));
      const sel = new Select(entries).value(String(cur)).onChange((v) => value.set(v));
      // Map the string-keyed selection back to the option's real value type.
      const byKey = new Map(field.options.map((o) => [String(o.value), o.value]));
      readers.set(field.key, () => byKey.get(value.get()) ?? value.get());
      systemBody.child(new FormRow(field.label, sel, { labelWidth: LABEL_W }));
      continue;
    }
    // bytes
    const cur = Number(opts.initial[field.key] ?? field.default);
    const entries = field.choices.map((v) => ({
      value: String(v),
      label: fmtMem(v),
    }));
    const value = signal<number>(cur);
    const sel = new Select(entries).value(String(cur)).onChange((v) => value.set(Number(v)));
    readers.set(field.key, () => value.get());
    systemBody.child(new FormRow(field.label, sel, { labelWidth: LABEL_W }));
  }

  const body = new Box().grow().minH(0).scroll().flexCol().gap(10).p(10);
  body.child(section("info-box", "General", generalBody));
  if (opts.fields.length) body.child(section("cpu", "System", systemBody));
  if (opts.onResetDisk) {
    const storageBody = new Box()
      .flexCol()
      .gap(8)
      .padX(10)
      .padY(8)
      .child(
        new Span(
          "Guest disk writes are kept in a per-machine overlay. Reset discards that overlay and the saved state, restoring the pristine base image.",
        ).opacity(0.85),
      )
      .child(
        new Button()
          .text("Reset Hard Disk…")
          .minW(140)
          .padX(12)
          .padY(3)
          .onClick(() => opts.onResetDisk?.()),
      );
    body.child(section("hdd", "Storage", storageBody));
  }

  // ── Footer (same recipe as gallery-view's Cancel/OK strip) ──
  const cancelBtn = new Button().text("Cancel").minW(76).padX(14).padY(3).onClick(opts.onCancel);
  const okBtn = new Button()
    .text("OK")
    .minW(76)
    .padX(14)
    .padY(3)
    .onClick(() => submit());
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.children([cancelBtn, okBtn]);

  function submit(): void {
    const values: Record<string, SettingValue> = {};
    for (const [key, read] of readers) values[key] = read();
    opts.onOk({ name: nameInput.getValue(), values });
  }
  nameInput.onEnter(() => submit());
  nameInput.onEscape(opts.onCancel);

  const root = new Window(chrome).fill().minH(0);
  root.children([body, foot]);

  return { root };
}

export function buildSettingsView(
  chrome: WindowChrome,
  opts: SettingsViewOpts,
): SettingsViewHandle {
  return mountView(chrome, () => settingsView(chrome, opts));
}
