// settings-view.ts — the per-VM "Settings" sheet: General (rename) +
// System (the backend-declared hardware knobs, one Select per
// SettingsField) with a Cancel/OK footer. Pure toolkit UI, mounted by
// index.ts as a sheet attached to the manager window (same
// mountToolkitWindow shape as gallery-view.ts). The view never interprets
// a config key — the field list (keys, labels, allowed values) comes
// straight from the backend's `settingsFields` declaration, and OK hands
// the picked values back verbatim for index.ts to normalize + persist.

import {
  Window,
  Box,
  Span,
  Icon,
  Button,
  Input,
  Select,
  FormRow,
  Panel,
  signal,
  fg,
  bgWindow,
  type Signal,
  type WindowChrome,
  type SelectEntry,
} from "../../../sdk/gui/toolkit.ts";
import { fmtMem } from "./store.ts";

/** A backend SettingsField (backend-types.js) as index.ts hands it over. */
export interface SettingsFieldSpec {
  key: string;
  label: string;
  choices: number[];
}

export interface SettingsResult {
  name: string;
  /** field key -> picked value, for EVERY field (defaults included) —
   *  index.ts normalizes against the profile defaults before storing. */
  values: Record<string, number>;
}

export interface SettingsViewHandle {
  root: Window;
}

export interface SettingsViewOpts {
  vmName: string;
  fields: SettingsFieldSpec[];
  /** field key -> current effective value (existing override or profile default). */
  initial: Record<string, number>;
  onCancel: () => void;
  onOk: (result: SettingsResult) => void;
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

export function buildSettingsView(
  chrome: WindowChrome,
  opts: SettingsViewOpts,
): SettingsViewHandle {
  const LABEL_W = 110;

  // ── General: rename ──
  const nameInput = new Input().value(opts.vmName).maxLen(80);
  const generalBody = new Box()
    .flexCol()
    .padX(10)
    .padY(8)
    .child(new FormRow("Name", nameInput, { labelWidth: LABEL_W }));

  // ── System: one Select per backend-declared field ──
  const picked = new Map<string, Signal<number>>();
  const systemBody = new Box().flexCol().gap(6).padX(10).padY(8);
  for (const field of opts.fields) {
    const current = opts.initial[field.key] ?? field.choices[0];
    const value = signal<number>(current);
    picked.set(field.key, value);
    const entries: SelectEntry[] = field.choices.map((v) => ({
      value: String(v),
      label: fmtMem(v),
    }));
    const sel = new Select(entries).value(String(current)).onChange((v) => value.set(Number(v)));
    systemBody.child(new FormRow(field.label, sel, { labelWidth: LABEL_W }));
  }

  const body = new Box().flex("1 1 auto").minH(0).scroll().flexCol().gap(10).p(10);
  body.child(section("info-box", "General", generalBody));
  if (opts.fields.length) body.child(section("cpu", "System", systemBody));

  // ── Footer (same recipe as gallery-view's Cancel/OK strip) ──
  const cancelBtn = new Button("Cancel").minW(76).padX(14).padY(3).onClick(opts.onCancel);
  const okBtn = new Button("OK")
    .minW(76)
    .padX(14)
    .padY(3)
    .onClick(() => submit());
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.children([cancelBtn, okBtn]);

  function submit(): void {
    const values: Record<string, number> = {};
    for (const [key, sig] of picked) values[key] = sig.get();
    opts.onOk({ name: nameInput.getValue(), values });
  }
  nameInput.onEnter(() => submit());
  nameInput.onEscape(opts.onCancel);

  const root = new Window(chrome).fill().minH(0);
  root.children([body, foot]);

  return { root };
}
