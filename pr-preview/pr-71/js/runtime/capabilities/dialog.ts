// pc-os/dialog — the imperative dialog API exposed to app compartments via the
// SES module map. Drop-in replacements for window.alert/confirm/prompt with the
// SAME return contracts (alert → void; confirm → boolean; prompt → string|null),
// plus customDialog for a rich body. Thin curated facade over the host dialog
// engine (openDialog → a modal Window).
//
// Host-instantiated (browser-only: dialog-host touches the DOM / window-manager),
// so this module is NOT headless-importable — its correctness is verified in the
// browser (dialog-e2e), like pc-os/vfs. App code does `require("pc-os/dialog")`;
// the functions run host-side and return promises across the membrane. A
// customDialog body is an inert WidgetTree (no DOM node crosses the membrane).
//
// Faithful to v1 js/dialog.js: alertDialog(message, {title, okLabel}),
// confirmDialog(message, {title, okLabel, cancelLabel}), promptDialog(message,
// {title, defaultValue, placeholder, okLabel, cancelLabel, trim}), customDialog
// ({title, body, okLabel, cancelLabel, cancel, width, height}).
import { openDialog } from "/js/runtime/dialog/dialog-host.ts";
import { Box, Text, Input } from "/js/ui/primitives.ts";
import type { WidgetTree } from "/js/ui/types.ts";

export interface AlertOpts {
  title?: string;
  okLabel?: string;
}
export function alertDialog(message: string, opts: AlertOpts = {}): Promise<void> {
  return openDialog({
    title: opts.title ?? "Alert",
    body: Text({ children: message ?? "" }),
    buttons: [{ label: opts.okLabel ?? "OK", value: undefined, variant: "primary" }],
    cancelValue: undefined,
    // Only one button; resolved value is always undefined — discard it.
  }).then(() => undefined);
}

export interface ConfirmOpts {
  title?: string;
  okLabel?: string;
  cancelLabel?: string;
}
export function confirmDialog(message: string, opts: ConfirmOpts = {}): Promise<boolean> {
  return openDialog({
    title: opts.title ?? "Confirm",
    body: Text({ children: message ?? "" }),
    buttons: [
      { label: opts.cancelLabel ?? "Cancel", value: false },
      { label: opts.okLabel ?? "OK", value: true, variant: "primary" },
    ],
    cancelValue: false,
    acceptValue: true,
    // Buttons and cancelValue are all boolean literals — compare to narrow unknown → boolean.
  }).then((v) => v === true);
}

export interface CustomOpts {
  title?: string;
  body: WidgetTree;
  okLabel?: string;
  cancelLabel?: string;
  // false → single primary button (no Cancel); e.g. an auto-apply "Done" form.
  cancel?: boolean;
  width?: number;
  height?: number;
}
export function customDialog(opts: CustomOpts): Promise<boolean> {
  const buttons: { label: string; value: unknown; variant?: "primary" | "default" }[] = [];
  if (opts.cancel !== false) buttons.push({ label: opts.cancelLabel ?? "Cancel", value: false });
  buttons.push({ label: opts.okLabel ?? "OK", value: true, variant: "primary" });
  return openDialog({
    title: opts.title ?? "",
    body: opts.body,
    buttons,
    cancelValue: false,
    acceptValue: true,
    width: opts.width,
    height: opts.height,
    initialFocus: "input",
    // Buttons and cancelValue are all boolean literals — compare to narrow unknown → boolean.
  }).then((v) => v === true);
}

/** A labelled button in a {@link choiceDialog}; `value` is what the promise resolves to. */
export interface ChoiceButton {
  label: string;
  value: string;
  variant?: "primary" | "default";
}
export interface ChoiceOpts {
  title?: string;
  body: WidgetTree;
  /** Rendered left → right; mark one `variant: "primary"` for the default/Enter action. */
  buttons: ChoiceButton[];
  width?: number;
  height?: number;
}
/**
 * A rich-body dialog with N labelled buttons — resolves to the clicked button's
 * `value`, or null on × / Escape / scrim dismiss. The general form behind
 * customDialog (OK/Cancel); use it when a form needs a third action (e.g. an
 * editor's Save / Cancel / Delete). Body is an inert WidgetTree.
 */
export function choiceDialog(opts: ChoiceOpts): Promise<string | null> {
  return openDialog({
    title: opts.title ?? "",
    body: opts.body,
    buttons: opts.buttons,
    cancelValue: null,
    width: opts.width,
    height: opts.height,
    initialFocus: "input",
  }).then((v) => (typeof v === "string" ? v : null));
}

export interface PromptOpts {
  title?: string;
  defaultValue?: string;
  placeholder?: string;
  okLabel?: string;
  cancelLabel?: string;
  // Trim the result (default true) — pass false to keep surrounding whitespace.
  trim?: boolean;
}
export function promptDialog(message: string, opts: PromptOpts = {}): Promise<string | null> {
  // Uncontrolled input; onInput mirrors keystrokes into `value` so OK/Enter can
  // read the final text (the facade built an inert spec, not a live DOM node).
  let value = opts.defaultValue != null ? String(opts.defaultValue) : "";
  const children: WidgetTree[] = [];
  if (message) children.push(Text({ children: message }));
  children.push(
    Input({
      value,
      placeholder: opts.placeholder,
      autofocus: true,
      style: { width: "100%", boxSizing: "border-box" },
      onInput: (v: string) => {
        value = v;
      },
    }),
  );
  const body = Box({ style: { display: "flex", flexDirection: "column", gap: "8px" }, children });
  return openDialog({
    title: opts.title ?? "",
    body,
    buttons: [
      { label: opts.cancelLabel ?? "Cancel", value: false },
      { label: opts.okLabel ?? "OK", value: true, variant: "primary" },
    ],
    cancelValue: false,
    acceptValue: true,
    initialFocus: "input",
    height: message ? 172 : 140,
  }).then((ok) => (ok ? (opts.trim === false ? value : value.trim()) : null));
}
