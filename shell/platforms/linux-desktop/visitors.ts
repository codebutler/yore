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
import type { AskedVisit, Shown } from "./visit-question.ts";
import { LEAVING_MS, type VisitorGate } from "./visitor-gate.ts";

const ICON = "remote-desktop";
/** How long `yore-netd` may take to end what the user ended. */
const STOP_MS = 2000;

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

/** The same in few words, for the icon's hint: the key is in its menu. The
 *  quotation marks say that it is a name, whatever word was chosen for one. */
const named = ({ name, key }: Visitor): string => {
  const clean = plainText(name, 40).replaceAll('"', "'");
  return clean ? `"${clean}"` : who({ name, key });
};

function worded(question: VisitQuestion): Shown {
  const always = "Also when you are away";
  const name = who(question);
  switch (question.grant) {
    case "shell":
      return {
        title: "Remote Terminal",
        message: `Allow ${name} to run commands on this computer?\n\nThey can do anything you can.`,
        always,
      };
    case "control":
      return {
        title: "Remote Control",
        message: `Allow ${name} to control this computer?\n\nThey can do anything you can.`,
        always,
      };
    default:
      return { title: "Screen Sharing", message: `Allow ${name} to see your screen?`, always };
  }
}

export function createVisitors(options: {
  readonly line: VisitorLine;
  readonly gate: Pick<VisitorGate, "visiting" | "keepPrivate">;
  readonly tray: { add(icon: TrayIconSpec): void; remove(id: string): void };
  /** Lights screens that are off: whoever sits here is asked something. */
  light(): void;
  /** Shows a question, until it is answered or `signal` aborts. */
  show(question: Shown, signal: AbortSignal): AskedVisit;
  notify(text: string): void;
}): Visitors {
  const { line, gate, tray } = options;
  /** Those not answered yet, in the order they came; only the first shows, so
   *  that a press meant for it never answers the next. */
  const questions = new Map<string, VisitQuestion>();
  let shown: { readonly id: string; readonly asked: AbortController } | null = null;
  /** What the user ended, and is still there. */
  const ending = new Map<string, ReturnType<typeof setTimeout>>();
  let here: readonly Visitor[] = [];
  /** What the user agreed to here, until it is done. */
  const agreed = new Set<string>();
  /** The last question, which a window effect may show until then; nobody but
   *  the one it was about has seen it. */
  let leaving: { readonly key: string; readonly until: number } | null = null;
  /** Whether somebody here sees the desktop who is not `key`. (Who has only a
   *  shell sees none of it.) */
  const seenByOthers = (key: string) =>
    here.some((visitor) => !visitor.shell && visitor.key !== key);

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
    const items: Menu[] = [new Menu("From Other Computers").header()];
    for (const visitor of here) {
      items.push(
        new Menu(
          `${visitor.shell ? "Terminal used by" : visitor.control ? "Controlled by" : "Viewed by"} ${who(visitor)}`,
        ).enabled(false),
      );
      if (visitor.control)
        items.push(
          new Menu("Stop Control").onClick(() => {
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
    const viewing = here.find(({ shell }) => !shell);
    const chief = controlling ?? viewing ?? first;
    const more = here.length > 1 ? `, and ${String(here.length - 1)} more` : "";
    const does = chief?.shell
      ? "uses a terminal here"
      : `${controlling ? "controls" : "sees"} this screen`;
    tray.add({
      id: ICON,
      icon: "px-monitor",
      label: chief ? `${named(chief)} ${does}${more}` : "",
      color: Color.danger,
      attention: controlling !== undefined,
      menu: menu(),
    });
  };

  /** Says who came without anyone being asked: the user trusted them once. */
  const announce = (visitors: readonly Visitor[]) => {
    for (const visitor of visitors) {
      const before = here.find(({ id }) => id === visitor.id);
      const asked = agreed.delete(`${visitor.shell ? "shell" : "view"} ${visitor.key}`);
      const askedControl = visitor.control && agreed.delete(`control ${visitor.key}`);
      if (visitor.control && !before?.control) {
        if (!askedControl) options.notify(`${who(visitor)} is controlling this computer.`);
      } else if (!before && !asked)
        options.notify(
          `${who(visitor)} is ${visitor.shell ? "using a terminal on this computer" : "viewing your screen"}.`,
        );
    }
  };

  const set = (visitors: readonly Visitor[]) => {
    announce(visitors);
    here = visitors;
    if (leaving && performance.now() < leaving.until) {
      // Someone the user trusts came while it leaves: they wait until it has.
      if (seenByOthers(leaving.key)) {
        leaving = null;
        gate.keepPrivate()();
      }
    } else leaving = null;
    for (const [about, limit] of ending) {
      const [what, id] = about.split(" ");
      const still = here.find((visitor) => visitor.id === id);
      if (still && (what === "visit" || still.control)) continue;
      clearTimeout(limit);
      ending.delete(about);
    }
    show();
  };

  const next = () => {
    const [first] = questions;
    if (shown || !first) return;
    const [id, question] = first;
    const asked = new AbortController();
    const mine = { id, asked };
    shown = mine;
    // Whoever sees the desktop already does not see this, nor answer it.
    const letGo = gate.keepPrivate();
    options.light();
    const { answer: answered, gone } = options.show(worded(question), asked.signal);
    // What they do right after a yes is not lost to a question that has left.
    // A window effect may still show its picture then: nobody else sees that,
    // whoever is here now or comes before it is off the screen.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const others = seenByOthers(question.key);
      leaving = others ? null : { key: question.key, until: performance.now() + LEAVING_MS };
      letGo(others ? undefined : gone);
    };
    asked.signal.addEventListener("abort", release, { once: true });
    void answered
      .catch((error: unknown) => {
        console.error("[linux-desktop] a visitor's question:", error);
        return null;
      })
      .then((answer) => {
        release();
        if (shown !== mine) return;
        shown = null;
        questions.delete(id);
        if (answer === "once" || answer === "always")
          agreed.add(`${question.grant} ${question.key}`);
        line.answer(id, answer);
        next();
      });
  };
  const withdraw = (id: string) => {
    questions.delete(id);
    if (shown?.id !== id) return;
    const { asked } = shown;
    shown = null;
    asked.abort();
  };

  return {
    set,
    any: () => here.some(({ id, shell }) => !shell && !ending.has(`visit ${id}`)),
    ask(id, question) {
      withdraw(id);
      // Nobody is here to answer. And while someone uses the desktop from
      // afar, a stranger's question would keep them from it.
      if (gate.visiting() === "no" || here.some(({ control }) => control)) {
        line.answer(id, null);
        return;
      }
      questions.set(id, question);
      next();
    },
    withdraw(id) {
      withdraw(id);
      next();
    },
    clear() {
      for (const id of Array.from(questions.keys())) {
        withdraw(id);
        line.answer(id, null);
      }
      agreed.clear();
      set([]);
    },
  };
}
