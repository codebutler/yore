// The Problems list every Wren editor with room for one shares (Wrench's
// Problems panel, Scribe's Problems tab) — UI only, over closed values: the
// language service's diagnostics (./diagnostics.ts) and the compiler's, as
// the app merged them. Grouped by file, errors first; a click shows the
// place and Enter (or a double-click) goes there. Slide's button-script
// dialog has no room: it shows the count and the squiggles only.

import {
  Box,
  Tree,
  computed,
  effect,
  foregroundColor as fg,
  signal,
  type TreeNode,
  Text,
} from "../../gui/toolkit.ts";
import type { DiagnosticSeverity } from "./types.ts";

/** One problem as a list shows it: a place and what is wrong there. */
export interface Problem {
  readonly unit: string;
  readonly line: number;
  readonly col: number;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
}

export interface ProblemsViewOptions {
  /** A unit id's name as a group heading. */
  readonly unitLabel: (unit: string) => string;
  /** Show a problem's place; `focus` moves the keyboard there too. */
  reveal(problem: Problem, focus: boolean): void;
}

export interface ProblemsView {
  readonly root: Box;
  /** Replace the list (the app's merged problems, in program order). */
  show(problems: readonly Problem[]): void;
  /** Go to the row last selected; false when none is. */
  activateSelected(): boolean;
}

const ICON: Readonly<Record<DiagnosticSeverity, string>> = {
  error: "cancel",
  warning: "warning-diamond",
  info: "info-box",
};
const RANK: Readonly<Record<DiagnosticSeverity, number>> = { error: 0, warning: 1, info: 2 };

/** "2 errors, 1 warning" — or "No problems". */
export function problemsSummary(problems: readonly { severity: DiagnosticSeverity }[]): string {
  const n = { error: 0, warning: 0, info: 0 };
  for (const p of problems) n[p.severity]++;
  const parts = [
    n.error ? `${String(n.error)} ${n.error === 1 ? "error" : "errors"}` : "",
    n.warning ? `${String(n.warning)} ${n.warning === 1 ? "warning" : "warnings"}` : "",
    n.info ? `${String(n.info)} ${n.info === 1 ? "note" : "notes"}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "No problems";
}

/** Problems in reading order: by unit as given, then line and column. */
export function sortProblems<T extends Problem>(
  problems: readonly T[],
  unitOrder: readonly string[],
): T[] {
  const rank = new Map(unitOrder.map((u, i) => [u, i]));
  return [...problems].sort(
    (a, b) =>
      (rank.get(a.unit) ?? 1e9) - (rank.get(b.unit) ?? 1e9) ||
      a.line - b.line ||
      a.col - b.col ||
      RANK[a.severity] - RANK[b.severity],
  );
}

export function createProblemsView(opts: ProblemsViewOptions): ProblemsView {
  const current = signal<readonly Problem[]>([]);
  const byId = new Map<string, Problem>();
  let selected: Problem | null = null;
  const heading = computed(() => {
    const list = current.get();
    if (list.length === 0) return "No problems in the program.";
    const files = new Set(list.map((p) => p.unit)).size;
    return `${problemsSummary(list)} in ${String(files)} ${files === 1 ? "file" : "files"} — Alt+F8 goes to the next.`;
  });
  const tree = new Tree().grow().minH(0);
  const nodes = computed((): TreeNode[] => {
    byId.clear();
    const groups = new Map<string, Problem[]>();
    for (const p of current.get()) {
      let list = groups.get(p.unit);
      if (!list) groups.set(p.unit, (list = []));
      list.push(p);
    }
    return [...groups].map(([unit, list]) => ({
      id: `u:${unit}`,
      label: opts.unitLabel(unit),
      icon: "file-text",
      count: list.length,
      children: list.map((p, i) => {
        const id = `p:${unit}:${String(i)}`;
        byId.set(id, p);
        return {
          id,
          label: `${String(p.line)}:${String(p.col)}  ${p.message}`,
          icon: ICON[p.severity],
        };
      }),
    }));
  });
  tree.own(
    effect(() => {
      const list = nodes.get();
      tree.nodes(list).expanded(list.map((n) => n.id));
    }),
  );
  tree
    .onSelect((id, kind) => {
      const p = kind === "leaf" ? byId.get(id) : undefined;
      selected = p ?? null;
      if (p) opts.reveal(p, false);
    })
    .onActivate((id) => {
      const p = byId.get(id);
      if (p) opts.reveal(p, true);
    });
  const root = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Problems")
    .children([
      new Text("").bindText(heading).size(12).foreground(fg(0.7)).padX(6).padY(4).flexNone(),
      tree,
    ]);
  /** A list's identity, for telling a real change from none. */
  const places = (list: readonly Problem[]) =>
    list
      .map((p) => `${p.unit}:${String(p.line)}:${String(p.col)}:${p.severity}:${p.message}`)
      .join("\n");
  return {
    root,
    show(list) {
      if (places(list) === places(current.get())) return;
      selected = null;
      current.set(list);
    },
    activateSelected() {
      if (!selected) return false;
      opts.reveal(selected, true);
      return true;
    },
  };
}
