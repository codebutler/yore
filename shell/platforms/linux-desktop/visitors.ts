// Whoever sees or uses this desktop from another computer, as the user has
// them: the question whether they may, an icon in the tray for as long as they
// do, and the way to end it there. `yore-netd` says who they are, and has made
// sure of it; it has no window to ask in.
import { Color, Menu } from "../../../sdk/gui/toolkit.ts";
import { plainText } from "../../../sdk/platform/native/linux/plain-text.ts";
import type {
  VisitAnswer,
  VisitQuestion,
  Visitor,
} from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { TrayIconSpec } from "../../../sdk/system/tray.ts";
import type { VisitorGate } from "./visitor-gate.ts";

const ICON = "remote-desktop";
/** How long `yore-netd` may take to end what the user ended. */
const STOP_MS = 2000;

/** A question as the user reads it. */
export interface Shown {
  readonly title: string;
  readonly message: string;
  /** The first at the right, the others left to right before it. */
  readonly buttons: readonly string[];
}

const ANSWERS: ReadonlyMap<string | null, VisitAnswer> = new Map([
  ["Allow Once", "once"],
  ["Always Allow", "always"],
  ["Deny", "deny"],
  ["Block", "block"],
]);

/** The line to the one that lets visitors in. */
export interface VisitorLine {
  answer(id: string, answer: VisitAnswer | null): void;
  /** The user ended a visit, or takes only the control. */
  stop(visitor: Visitor, what: "control" | "visit"): void;
  /** Ends everything that comes over it. */
  cut(): void;
}

export interface Visitors {
  /** Who is here now, in place of whoever was. */
  set(visitors: readonly Visitor[]): void;
  ask(id: string, question: VisitQuestion): void;
  /** It has no use for the answer any more. */
  withdraw(id: string): void;
  /** Whether someone sees the desktop, whom the tray names and the user has
   *  not sent away. */
  any(): boolean;
  /** Nobody is, and nobody asks. */
  clear(): void;
}

/** A visitor as the user reads them. The name is of their choosing, the key
 *  is not. */
const who = ({ name, key }: Pick<Visitor, "name" | "key">): string => {
  const short = `${plainText(key, 12).replace("…", "")}…`;
  const clean = plainText(name, 40);
  return clean ? `${clean} (${short})` : short;
};

function worded(question: VisitQuestion): Shown {
  const someone = who(question);
  const buttons = ["Allow Once", "Block", "Deny", "Always Allow"];
  return question.grant === "control"
    ? {
        title: "Remote Desktop",
        message: `${someone} wants to use your desktop.\n\nWhoever uses it can do everything you can: open and change your files, run programs, and send things in your name.\n\nAlways Allow lets them in from now on without asking, also when nobody is here, unless the screen is locked.`,
        buttons,
      }
    : {
        title: "Remote Desktop",
        message: `${someone} wants to see your desktop, with everything on it.\n\nAlways Allow lets them see it from now on without asking, also when nobody is here, unless the screen is locked.`,
        buttons,
      };
}

export function createVisitors(options: {
  readonly line: VisitorLine;
  readonly gate: Pick<VisitorGate, "visiting" | "keepPrivate">;
  readonly tray: { add(icon: TrayIconSpec): void; remove(id: string): void };
  /** Shows a question; its button's label, or null. */
  show(question: Shown, signal: AbortSignal): Promise<string | null>;
  notify(text: string): void;
}): Visitors {
  const { line, gate, tray } = options;
  const questions = new Map<string, AbortController>();
  /** What the user ended, and is still there. */
  const ending = new Map<string, ReturnType<typeof setTimeout>>();
  let here: readonly Visitor[] = [];
  /** What the user agreed to here, until it is done. */
  const agreed = new Set<string>();

  const end = (visitor: Visitor, what: "control" | "visit") => {
    const about = `${what} ${visitor.id}`;
    if (!ending.has(about))
      ending.set(
        about,
        setTimeout(() => {
          console.warn("[linux-desktop] a visit did not end when it was asked to");
          line.cut();
        }, STOP_MS),
      );
    line.stop(visitor, what);
  };

  const menu = () => {
    const items: Menu[] = [new Menu("Remote Desktop").header()];
    for (const visitor of here) {
      items.push(
        new Menu(`${visitor.control ? "Controlled by" : "Viewed by"} ${who(visitor)}`).enabled(
          false,
        ),
      );
      if (visitor.control)
        items.push(
          new Menu("Revoke Control").onClick(() => {
            end(visitor, "control");
          }),
        );
      items.push(
        new Menu("Disconnect").onClick(() => {
          end(visitor, "visit");
        }),
      );
    }
    return new Menu().replaceItems(items);
  };

  const show = () => {
    if (!here.length) {
      tray.remove(ICON);
      return;
    }
    const controlling = here.find(({ control }) => control);
    const [first] = here;
    const named = controlling ?? first;
    const more = here.length > 1 ? ` and ${String(here.length - 1)} more` : "";
    tray.add({
      id: ICON,
      icon: "px-monitor",
      label: named
        ? `Your desktop is ${controlling ? "controlled" : "viewed"} by ${who(named)}${more}`
        : "",
      color: Color.danger,
      attention: controlling !== undefined,
      menu: menu(),
    });
  };

  /** Says who came without anyone being asked: the user trusted them once. */
  const announce = (visitors: readonly Visitor[]) => {
    for (const visitor of visitors) {
      const before = here.find(({ id }) => id === visitor.id);
      const asked = agreed.delete(`view ${visitor.key}`);
      const askedControl = visitor.control && agreed.delete(`control ${visitor.key}`);
      if (visitor.control && !before?.control) {
        if (!askedControl) options.notify(`${who(visitor)} uses your desktop now.`);
      } else if (!before && !asked) options.notify(`${who(visitor)} sees your desktop now.`);
    }
  };

  const set = (visitors: readonly Visitor[]) => {
    announce(visitors);
    here = visitors;
    for (const [about, limit] of ending) {
      const [what, id] = about.split(" ");
      const still = here.find((visitor) => visitor.id === id);
      if (still && (what === "visit" || still.control)) continue;
      clearTimeout(limit);
      ending.delete(about);
    }
    show();
  };

  return {
    set,
    any: () => here.some(({ id }) => !ending.has(`visit ${id}`)),
    ask(id, question) {
      questions.get(id)?.abort();
      // Nobody is here to answer. And while someone uses the desktop from
      // afar, a stranger's question would keep them from it.
      if (gate.visiting() === "no" || here.some(({ control }) => control)) {
        line.answer(id, null);
        return;
      }
      const asked = new AbortController();
      questions.set(id, asked);
      // Whoever sees the desktop already does not see this, nor answer it.
      const release = gate.keepPrivate();
      asked.signal.addEventListener("abort", release, { once: true });
      void options
        .show(worded(question), asked.signal)
        .catch((error: unknown) => {
          console.error("[linux-desktop] a visitor's question:", error);
          return null;
        })
        .then((label) => {
          release();
          if (questions.get(id) !== asked) return;
          questions.delete(id);
          const answer = ANSWERS.get(label) ?? null;
          if (answer === "once" || answer === "always")
            agreed.add(`${question.grant} ${question.key}`);
          line.answer(id, answer);
        });
    },
    withdraw(id) {
      questions.get(id)?.abort();
      questions.delete(id);
    },
    clear() {
      for (const asked of questions.values()) asked.abort();
      questions.clear();
      agreed.clear();
      set([]);
    },
  };
}
