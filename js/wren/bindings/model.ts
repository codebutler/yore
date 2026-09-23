// Descriptor → the member models Help and the editors read, so neither has to
// parse generated Wren back out of the bootstrap:
//   - `bindingClass` is the shape Help's reference builds a class page from
//     (js/apps/help/wren-ref.ts `WrenClass`), members keyed by the canonical
//     signature docs/wren/**.md headings use;
//   - `bindingCompletionSymbols` feeds Scribe's (and Wrench's) completion
//     scope, each member carrying its descriptor description as hover info.

import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionSymbol,
} from "../../../sdk/gui/toolkit.ts";
import type { AnyDesc, ClassDesc, ServiceDesc, ValueDesc } from "./define.ts";
import { bindingSignatures } from "./signatures.ts";

export interface BindingMember {
  readonly signature: string;
  readonly display: string;
  readonly kind: "method" | "getter" | "setter";
  readonly isStatic: boolean;
}

export interface BindingClass {
  readonly name: string;
  readonly superclass: string | null;
  readonly isForeign: false;
  readonly description: string;
  readonly members: BindingMember[];
}

type Classy = ServiceDesc | ClassDesc | ValueDesc;

export function bindingClass(desc: Classy): BindingClass {
  return {
    name: desc.name,
    superclass: desc.kind !== "service" && desc.extends ? desc.extends.name : null,
    isForeign: false,
    description: desc.description,
    members: bindingSignatures(desc).map(({ signature, display, kind, isStatic }) => ({
      signature,
      display,
      kind,
      isStatic,
    })),
  };
}

/** One completion symbol per class. Arity overloads collapse to one row;
 *  setters are offered through their getter. */
export function bindingCompletionSymbols(descs: readonly AnyDesc[]): CodeEditorCompletionSymbol[] {
  return descs.flatMap((desc): CodeEditorCompletionSymbol[] => {
    if (desc.kind === "topic") return [];
    const members: CodeEditorCompletionMember[] = [];
    const seen = new Set<string>();
    for (const s of bindingSignatures(desc)) {
      if (s.kind === "setter") continue;
      const name = s.display.replace(/\(.*$/, "");
      if (seen.has(name)) continue;
      seen.add(name);
      members.push({
        name,
        kind: s.kind === "getter" ? "property" : "method",
        detail: s.typed,
        ...(s.description ? { info: s.description } : {}),
      });
    }
    return [{ name: desc.name, kind: "class", info: desc.description, members }];
  });
}
