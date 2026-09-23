// The host side of the Dialog descriptor (dialog.ts). One implementation for
// every VM: the stdlib's own opens screen modals; a Wrench run passes its
// dispatching form's window, so the same calls come up as sheets on it.
//
// The widget bodies (a message with an icon, the colour and font pickers)
// load lazily: a VM that never asks for one does not pull in the toolkit.

import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { implement } from "../bindings/define.ts";
import { alertDialog, confirmDialog, customDialog, promptDialog } from "../../dialog.ts";
import { FONT_FAMILIES } from "../../font-families.ts";
import { Dialog } from "./dialog.ts";

/** A font as it crosses (the Font value's fields). */
export interface FontValue {
  readonly name: string;
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

export const DEFAULT_FONT: FontValue = {
  name: "",
  size: 14,
  bold: false,
  italic: false,
  underline: false,
};

export interface DialogHost {
  /** The window a dialog sheets onto; null opens it in the middle of the
   *  screen, above every window. */
  parent(): Window | null;
  /** The title a dialog gets when the script gives none. */
  title?(): string | undefined;
  /** The palette the colour picker's theme row reads. */
  environment(): UiEnvironment;
}

const ICONS: Readonly<Record<string, string>> = {
  info: "info-box",
  warning: "warning-diamond",
  error: "square-alert",
  question: "wrench-question",
};

/** The glyph for Dialog.show's `icon`, or null for none. */
export function dialogIcon(icon: string | null | undefined): string | null {
  return icon ? (ICONS[icon] ?? null) : null;
}

/** Dialog.show's answer: the chosen button's label, or null (Escape, the
 *  close box). customDialog answers true for its OK (first) button and the
 *  value of an extra one. */
export function showResult(buttons: readonly string[], answer: unknown): string | null {
  if (answer === true) return buttons[0] ?? null;
  if (typeof answer === "string" && buttons.includes(answer)) return answer;
  return null;
}

/** A picked or given font, clamped to what the desktop can draw. */
export function fontValue(raw: Partial<FontValue> | null | undefined): FontValue {
  const name = typeof raw?.name === "string" ? raw.name : "";
  const size = Number(raw?.size);
  return {
    name: FONT_FAMILIES.some((f) => f.value === name) ? name : "",
    size: Number.isFinite(size) ? Math.max(6, Math.min(96, Math.round(size))) : DEFAULT_FONT.size,
    bold: raw?.bold === true,
    italic: raw?.italic === true,
    underline: raw?.underline === true,
  };
}

/** `options` as a Map, whether the script gave the one option as a String. */
function asOptions<T extends object>(
  value: string | T | null | undefined,
  key: string,
): Partial<T> {
  if (value == null) return {};
  return typeof value === "string" ? ({ [key]: value } as Partial<T>) : value;
}

export function dialogHost(host: DialogHost) {
  const titled = (title: string | null | undefined) => {
    const text = title || host.title?.();
    return text ? { title: text } : {};
  };
  const parent = () => {
    const win = host.parent();
    return win ? { parent: win } : {};
  };
  return implement(Dialog, {
    alert: async ({ message, options }) => {
      const o = asOptions<{ title?: string | null }>(options, "title");
      await alertDialog(message, { ...titled(o.title), ...parent() });
    },
    confirm: async ({ message, options }) => {
      const o = asOptions<{ title?: string | null }>(options, "title");
      return !!(await confirmDialog(message, { ...titled(o.title), ...parent() }));
    },
    prompt: async ({ message, options }) => {
      const o = asOptions<{ title?: string | null; default?: string | null }>(options, "default");
      return promptDialog(message, {
        ...titled(o.title),
        ...(o.default != null ? { defaultValue: o.default } : {}),
        ...parent(),
      });
    },
    show: async ({ message, options }) => {
      const buttons = options?.buttons?.length ? options.buttons : ["OK"];
      const { messageBody } = await import("../dialog-bodies.ts");
      const answer = await customDialog({
        ...titled(options?.title),
        body: messageBody(message, dialogIcon(options?.icon)),
        okLabel: buttons[0],
        cancel: false,
        extraButtons: buttons.slice(1).map((label) => ({ label, value: label })),
        ...parent(),
      });
      return showResult(buttons, answer);
    },
    openFile: ({ options }) => pickFile(options ?? {}, false),
    saveFile: ({ options }) => pickFile(options ?? {}, true),
    pickColor: async ({ color }) => {
      const { colorBody } = await import("../dialog-bodies.ts");
      const start = color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#000000";
      const picker = colorBody(start, host.environment());
      const ok = await customDialog({
        ...titled("Color"),
        body: picker.body,
        okLabel: "OK",
        cancelLabel: "Cancel",
        ...parent(),
      });
      return ok === true ? picker.value() : null;
    },
    pickFont: async ({ font }) => {
      const { fontBody } = await import("../dialog-bodies.ts");
      const picker = fontBody(font ? fontValue(font) : DEFAULT_FONT);
      const ok = await customDialog({
        ...titled("Font"),
        body: picker.body,
        okLabel: "OK",
        cancelLabel: "Cancel",
        ...parent(),
      });
      return ok === true ? fontValue(picker.value()) : null;
    },
  });

  async function pickFile(
    opts: {
      title?: string | null;
      folder?: string | null;
      name?: string | null;
      kinds?: readonly string[] | null;
    },
    save: boolean,
  ): Promise<string | null> {
    const { pickPath } = await import("../../file-picker.ts");
    const win = host.parent();
    return pickPath({
      title: opts.title || (save ? "Save As" : "Open"),
      mode: save ? "save" : "file",
      startPath: opts.folder || "/Home/Documents",
      okLabel: save ? "Save" : "Open",
      ...(opts.kinds?.length && !save ? { accept: [...opts.kinds] } : {}),
      ...(save && opts.name ? { defaultName: opts.name } : {}),
      ...(win ? { parent: win } : {}),
    });
  }
}
