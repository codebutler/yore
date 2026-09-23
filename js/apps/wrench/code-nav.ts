// Wrench's Code-tab helpers — pure, bun-tested: what the Code tab folds, how
// the Outline spells a member, and the navigation debug trace. What a name
// IS — hover, completion, Go to Definition — is the Wren language service's
// (js/wren/language/, with Wrench's provider in language-provider.ts).

import type { CodeEditorFoldRange } from "../../../sdk/gui/toolkit.ts";
import type { Outline, OutlineMember } from "../../wrench-runtime/code-model.ts";
import { readLocalStorage } from "../../../sdk/platform/storage.ts";

/** `localStorage["yore.wrench.navDebug"]="1"` traces Wrench's side of code
 *  navigation — what each hover and Go to Definition asked the language
 *  service and where it landed — as `[wrench-nav]` lines. The service's own
 *  resolution traces under `yore.wren.langDebug` (`[wren-lang]`). */
export function navDebug(...args: unknown[]): void {
  if (readLocalStorage("yore.wrench.navDebug") === "1") console.debug("[wrench-nav]", ...args);
}

/** Every class and every member that spans more than one line. */
export function foldRegions(tree: Outline): CodeEditorFoldRange[] {
  const out: CodeEditorFoldRange[] = [];
  for (const cls of tree.classes) {
    if (cls.endLine > cls.startLine) out.push({ from: cls.startLine, to: cls.endLine });
    for (const m of cls.members)
      if (m.endLine > m.startLine) out.push({ from: m.startLine, to: m.endLine });
  }
  return out;
}

/** A member as the user wrote its header: `total(bill, tip)`, a getter's
 *  bare name (`static helper`), a setter's `name=(value)`. The outline's
 *  own signature cannot tell a static getter from a method. */
export function memberHead(source: string, m: OutlineMember): string {
  // A getter has no parameter list after its name (`static helper { … }`);
  // the setter's name already ends in `=`.
  const header = source.slice(m.start).split("\n")[0] ?? "";
  const at = header.indexOf(m.name);
  const takesList =
    at >= 0 &&
    header
      .slice(at + m.name.length)
      .trimStart()
      .startsWith("(");
  const getter = m.kind === "getter" || (m.kind !== "setter" && !takesList);
  const head = getter ? m.name : `${m.name}(${m.params.join(", ")})`;
  return m.kind === "static" ? `static ${head}` : head;
}
