// Customize Toolbar over a toolbar the caller keeps. A window's own toolbar
// is customized by its `toolbar.customize` command; this is the same sheet
// over a model, for a program that arranges a toolbar that is not a window's
// own — Wrench's designer arranges the toolbar of the form it is designing.
// The sheet changes nothing itself: each edit is reported to the model's
// `onChange`, and the model's signals say what the toolbar became.

import type { ToolbarCustomizerModel } from "../../gui/internal/widgets/toolbar-customizer.ts";
import type { Window } from "../../gui/toolkit.ts";
import { openToolbarCustomizeSheet } from "./internal/toolbar-customize-sheet.ts";

export type {
  ToolbarCustomizerChange,
  ToolbarCustomizerModel,
  ToolbarOffer,
} from "../../gui/internal/widgets/toolbar-customizer.ts";

/**
 * Opens the Customize Toolbar sheet on `parent` over `model`. A second call
 * with the same model object while its sheet is open joins that sheet (a
 * fresh model object is a fresh sheet, so a caller that must have one sheet
 * keeps its own guard). Resolves when the sheet closes, or at once when
 * `parent` is gone.
 */
export async function customizeToolbar(
  parent: Window,
  model: ToolbarCustomizerModel,
): Promise<void> {
  await (
    await openToolbarCustomizeSheet(parent, model)
  )?.closed;
}
