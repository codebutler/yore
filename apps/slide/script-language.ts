// What a Slide button script can name, for the Wren language service —
// pure, bun-tested. A script runs as the body of a click handler on top of
// the session prelude (script-prelude.ts): the `Slide` class and the deck's
// `G` map, plus the whole Wren library. The `Slide` class is read from the
// prelude itself, so completion and hover cannot offer a member the runtime
// lacks; the descriptions are this file's.
//
// Honest scope: scripts have no receiver (`this`), no card or button object
// and no message handlers — the runtime gives them none, so neither does
// this provider.

import { memberHead, outline } from "../../sdk/wren/outline.ts";
import { memberTypes } from "../../sdk/wren/language/declared.ts";
import type {
  LangClass,
  LangGlobal,
  LangMember,
  LanguageProvider,
} from "../../sdk/wren/language/types.ts";
import { SLIDE_PRELUDE } from "./script-prelude.ts";

/** The language service's id for the script being edited. */
export const SCRIPT_UNIT = "script";

const DESCRIPTIONS: Readonly<Record<string, string>> = {
  goTo: "Go to card n, counting from 0.",
  count: "The number of cards in the stack.",
  index: "The current card's position, counting from 0.",
  answer: "Show message in an alert and wait until it is dismissed.",
  beep: "Play the system beep.",
  wait: "Pause the script for a number of seconds.",
  openUrl: "Open a URL (a web page, or any app's scheme).",
  openFile: "Show the file at a path in Filer, for the user to open.",
  current: "The current card's number, counting from 1.",
  go: "Go to card n, counting from 1.",
  next: "Go to the next card.",
  previous: "Go to the previous card.",
  prev: "Go to the previous card (short for previous()).",
  first: "Go to the first card.",
  last: "Go to the last card.",
};

function slideClass(): LangClass {
  const cls = outline(SLIDE_PRELUDE).classes.find((c) => c.name === "Slide");
  // The prelude's annotations are the types (count as Num, goTo(n as Num)).
  const members = cls
    ? cls.members.map((m): LangMember => {
        const types = memberTypes(cls, m);
        return {
          name: m.name,
          kind: m.parens ? "method" : "getter",
          isStatic: m.isStatic,
          display: memberHead(SLIDE_PRELUDE, m).replace(/^static /, ""),
          ...(DESCRIPTIONS[m.name] ? { description: DESCRIPTIONS[m.name] } : {}),
          params: m.params.map((name, i) => {
            const type = types.params[i];
            return type ? { name, type } : { name };
          }),
          ...(types.returns ? { returns: types.returns } : {}),
        };
      })
    : [];
  return {
    name: "Slide",
    origin: "model",
    superclass: "Object",
    description: "The stack a button script runs in: move between cards, talk to the user.",
    members,
    definition: { kind: "declaration", className: "Slide" },
    library: "Slide button scripts",
  };
}

const DECK_GLOBALS: readonly LangGlobal[] = [
  {
    name: "G",
    type: {
      kind: "class",
      name: "Map",
      args: [{ kind: "class", name: "String" }, { kind: "any" }],
    },
    detail: "G as Map(of String, Any)",
    description:
      "The deck's globals: a map that keeps its values across clicks for one Play or Present run.",
    kind: "variable",
  },
];

/** A Slide button script's provider: the script, the `Slide` class and `G`. */
export function slideScriptProvider(script: () => string): LanguageProvider {
  const classes = [slideClass()];
  return {
    units: () => [{ id: SCRIPT_UNIT, source: script(), label: "the button's script" }],
    classes: () => classes,
    globals: () => DECK_GLOBALS,
  };
}
