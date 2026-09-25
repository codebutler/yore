// Wrench's Code-tab helpers — pure, bun-tested: the navigation debug trace.
// What the Code tab folds and how the Outline spells a member are the shared
// Wren outline's (sdk/wren/outline.ts — Scribe and Slide show the same); what
// a name IS — hover, completion, Go to Definition — is the Wren language
// service's (sdk/wren/language/, with Wrench's provider in
// language-provider.ts).

import { readLocalStorage } from "../../../sdk/platform/storage.ts";

export { foldRegions, memberHead } from "../../../sdk/wren/outline.ts";

/** `localStorage["yore.wrench.navDebug"]="1"` traces Wrench's side of code
 *  navigation — what each hover and Go to Definition asked the language
 *  service and where it landed — as `[wrench-nav]` lines. The service's own
 *  resolution traces under `yore.wren.langDebug` (`[wren-lang]`). */
export function navDebug(...args: unknown[]): void {
  if (readLocalStorage("yore.wrench.navDebug") === "1") console.debug("[wrench-nav]", ...args);
}
