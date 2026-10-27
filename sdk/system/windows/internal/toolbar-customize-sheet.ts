// toolbar-customize-sheet.ts — the Customize Toolbar sheet: a dialog on the
// window around a ToolbarCustomizer, its Done button the dialog's only one.
// toolkit-app.ts installs `toolbarCustomizeHost` as the desktop's host.

import type {
  ToolbarCustomizer,
  ToolbarCustomizerModel,
} from "../../../gui/internal/widgets/toolbar-customizer.ts";
import type { ToolbarCustomizeHost } from "../../../gui/internal/toolbar-customize-host.ts";
import { Window } from "../../../gui/toolkit.ts";
import type { Dispose } from "../../../std/signal.ts";
import { pushHandler } from "../../keyboard.ts";

/** An open sheet. */
export interface ToolbarCustomizeSheet {
  /** The sheet's body. */
  readonly customizer: ToolbarCustomizer;
  /** Settles when the sheet closes. */
  readonly closed: Promise<void>;
}

/** The customizer's width when the window leaves room for it. */
const PREFERRED_WIDTH = 480;
/** The narrowest it gets: "Show:", the Icons / Icons and Text bar and Reset
 *  still fit on a line; the well, the toolbar copy and the text wrap. */
export const MINIMUM_WIDTH = 360;

/**
 * The customizer's width in a sheet on a window `ownerWidth` wide: its
 * preferred width, less what the sheet would hang past the window's sides,
 * never below the minimum. `chrome` is what the sheet's frame adds around
 * the customizer (its border and the dialog's padding), as measured.
 */
export function customizerWidth(ownerWidth: number, chrome: number): number {
  return Math.round(Math.max(MINIMUM_WIDTH, Math.min(PREFERRED_WIDTH, ownerWidth - chrome)));
}

/** The window a widget is the content of, or null. */
function windowOf(widget: ToolbarCustomizer): Window | null {
  for (let node = widget.parent; node; node = node.parent) if (node instanceof Window) return node;
  return null;
}

/** The sheets open now, one per window's own toolbar or per model. */
const open = new WeakMap<object, Promise<ToolbarCustomizeSheet | null>>();

/**
 * Opens the Customize Toolbar sheet on `owner` for its own toolbar, or —
 * given a `model` — for a toolbar the caller keeps (a designer's form):
 * the open sheet when there is one; null when the window is gone.
 *
 * Enter in the well appends the selected item. The dialog's own Enter (Done)
 * sits on the key stack and would take it first, so while the well has the
 * focus a handler of our own is pushed above it, as the Rename prompt does.
 */
export function openToolbarCustomizeSheet(
  owner: Window,
  model?: ToolbarCustomizerModel,
): Promise<ToolbarCustomizeSheet | null> {
  const key = model ?? owner;
  const existing = open.get(key);
  if (existing) return existing;
  const opening = (async (): Promise<ToolbarCustomizeSheet | null> => {
    const [{ customDialog }, { ToolbarCustomizer }] = await Promise.all([
      import("../../dialog.ts"),
      import("../../../gui/internal/widgets/toolbar-customizer.ts"),
    ]);
    if (owner.lifecycle !== "mounted") return null;
    const customizer = new ToolbarCustomizer(model ?? owner).w(PREFERRED_WIDTH);
    // A sheet is no wider than its window: once the sheet is laid out, the
    // frame's own chrome is measured (once — a frame that has not yet
    // followed a narrower body must not count twice) and the customizer
    // narrows to fit, its well and toolbar copy wrapping.
    let chrome: number | null = null;
    customizer.onResize((sample) => {
      if (sample.id !== customizer.id || owner.lifecycle !== "mounted") return;
      const sheet = windowOf(customizer);
      if (!sheet) return;
      // A frame that has not yet followed its body reads no wider than it:
      // wait for the next resize rather than latch a chrome of nothing.
      if (chrome === null) {
        const measured = sheet.frame().width - sample.width;
        if (measured <= 0) return;
        chrome = measured;
      }
      const width = customizerWidth(owner.frame().width, chrome);
      if (width !== Math.round(sample.width)) customizer.w(width);
    });
    let offKeys: Dispose | null = null;
    const stopWatching = customizer.onWellFocusChange((focused) => {
      offKeys?.();
      offKeys = focused
        ? pushHandler("toolbar-customize", (e) => e.key === "Enter" && customizer.addSelectedWell())
        : null;
    });
    const dialog = customDialog({
      title: "Customize Toolbar",
      body: customizer,
      okLabel: "Done",
      cancel: false,
      parent: owner,
      initialFocus: customizer.well,
    });
    const closed = dialog.result().then(
      () => void 0,
      () => void 0,
    );
    void closed.finally(() => {
      stopWatching();
      offKeys?.();
      offKeys = null;
      open.delete(key);
    });
    return { customizer, closed };
  })();
  open.set(key, opening);
  void opening.then(
    (sheet) => {
      if (!sheet) open.delete(key);
    },
    () => open.delete(key),
  );
  return opening;
}

/** The desktop's Customize Toolbar host. */
export const toolbarCustomizeHost: ToolbarCustomizeHost = {
  async open(owner) {
    await (
      await openToolbarCustomizeSheet(owner)
    )?.closed;
  },
};
