// The two views Find All References and Rename Symbol share across every Wren
// editor (Wrench's Code tabs, Scribe, Slide's button scripts) — UI only, over
// the language service's closed values (./symbols.ts). The editor wiring is
// ./editor.ts; where edits land and where the panel lives are the app's.
//
//   renamePrompt       the inline prompt under the caret: the new name,
//                      checked as it is typed (legal Wren, free in its scope,
//                      the app's own rules), and a preview of every edit in
//                      every file. Enter renames, Escape leaves it.
//   ReferencesView     the result list: grouped by file, the declaration
//                      marked, a click shows the place and Enter (or a
//                      double-click) goes there.

import {
  Box,
  Button,
  Input,
  Tree,
  computed,
  dangerColor,
  effect,
  foregroundColor as fg,
  openPopover,
  signal,
  windowColor,
  type Popover,
  type TreeNode,
  Text,
} from "../../gui/toolkit.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import { pushHandler } from "../../system/keyboard.ts";
import type { ReferencesResult, RenamePlan, SymbolInfo, SymbolReference } from "./types.ts";
import { bindWidget } from "../../gui/reactive.ts";

const KIND_WORD: Readonly<Record<SymbolInfo["kind"], string>> = {
  class: "class",
  method: "method",
  property: "property",
  constructor: "constructor",
  field: "field",
  variable: "variable",
  parameter: "parameter",
  object: "object",
  type: "type",
};

// ── Rename ─────────────────────────────────────────────────────────────────

export interface RenamePromptOptions {
  /** Where the prompt hangs from (the caret, or where the menu was opened). */
  readonly anchor: { left: number; top: number; right: number; bottom: number };
  readonly environment: UiEnvironment;
  readonly symbol: SymbolInfo;
  /** A unit id's name for the preview. */
  readonly unitLabel: (unit: string) => string;
  /** The plan for a name (asked on every keystroke). */
  plan(name: string): RenamePlan;
  /** Apply the plan: a refusal, or null when it is done. */
  apply(plan: Extract<RenamePlan, { ok: true }>): string | null;
  /** The prompt closed (renamed or not): the editor takes the keyboard back. */
  onClose?(): void;
}

/** A one-line preview of an edited line: the line as it will read. */
function previewLine(plan: Extract<RenamePlan, { ok: true }>, unit: string, line: number): string {
  const u = plan.units.find((x) => x.unit === unit);
  if (!u) return "";
  return (u.after.split("\n")[line - 1] ?? "").trim();
}

export function renamePrompt(opts: RenamePromptOptions): Popover {
  const { symbol } = opts;
  const name = signal(symbol.name);
  const result = computed(() => opts.plan(name.get()));
  const error = signal<string | null>(null);
  let handle: Popover | null = null;

  const input = new Input()
    .value(symbol.name)
    .w(260)
    .ariaLabel(`New name for ${symbol.name}`)
    .autocomplete("off")
    .spellcheck(false)
    .onInput((v) => {
      error.set(null);
      name.set(v);
    });
  const summary = computed(() => {
    const plan = result.get();
    const problem = error.get();
    if (problem) return problem;
    if (!plan.ok) return name.get() === symbol.name ? "Type the new name." : plan.error;
    const edits = plan.units.reduce((n, u) => n + u.edits.length, 0);
    const files = plan.units.length;
    return `${String(edits)} ${edits === 1 ? "edit" : "edits"} in ${String(files)} ${files === 1 ? "file" : "files"}${plan.leftAlone.length ? ` · ${String(plan.leftAlone.length)} untyped ${plan.leftAlone.length === 1 ? "send" : "sends"} left alone` : ""}`;
  });
  const bad = computed(
    () => error.get() !== null || (!result.get().ok && name.get() !== symbol.name),
  );
  const rows = computed(() => {
    const plan = result.get();
    if (!plan.ok) return [];
    const out: { unit: string | null; text: string }[] = [];
    for (const u of plan.units) {
      out.push({ unit: u.unit, text: opts.unitLabel(u.unit) });
      const lines = [...new Set(u.edits.map((e) => e.line))];
      for (const line of lines)
        out.push({ unit: null, text: `${String(line)}: ${previewLine(plan, u.unit, line)}` });
    }
    return out;
  });
  // The preview's rows follow the plan (a few dozen at most: rebuilding
  // them is cheaper than keying them).
  const preview = bindWidget(() =>
    new Box()
      .flexCol()
      .children(
        rows
          .get()
          .map((row) =>
            row.unit !== null
              ? new Text(row.text).size(12).weight("bold").mT(4)
              : new Text(row.text)
                  .style("inline")
                  .codeFont()
                  .size(12)
                  .foreground(fg(0.8))
                  .padX(8)
                  .nowrap()
                  .clip(),
          ),
      ),
  )
    .scrollY()
    .maxH(180)
    .minH(0);

  function run(): void {
    const plan = result.get();
    if (!plan.ok) {
      if (name.get() === symbol.name) close();
      return;
    }
    const refusal = opts.apply(plan);
    if (refusal) error.set(refusal);
    else close();
  }
  function close(): void {
    handle?.close();
  }
  // Enter and Escape are the prompt's while it is open: on the desktop's key
  // stack above whatever opened it — a dialog around the editor (Slide's
  // button script) would otherwise take Enter as its OK.
  const offKeys = pushHandler(
    "wren-rename",
    (e) => {
      if (e.key === "Enter") {
        run();
        return true;
      }
      if (e.key === "Escape") {
        close();
        return true;
      }
      return false;
    },
    { keys: ["Enter", "Escape"] },
  );

  const renameButton = new Button("Rename")
    .onClick(() => {
      run();
    })
    .bindEnabled(computed(() => result.get().ok));
  const content = new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .w(420)
    .background(windowColor())
    .border(fg(0.35))
    .shadow(fg(0.3), 0, 4, 14)
    .ariaLabel(`Rename ${symbol.name}`)
    .children([
      new Text(`Rename ${KIND_WORD[symbol.kind]} ${symbol.name}`).size(13).foreground(fg(0.7)),
      new Box().flexRow().gap(6).children([input, renameButton]),
      new Text("")
        .bindText(summary)
        .size(12)
        .bindForeground(computed(() => (bad.get() ? dangerColor() : fg(0.65)))),
      preview,
    ]);

  handle = openPopover(
    {
      anchor: opts.anchor,
      content,
      placement: "bottom-start",
      band: "menu",
    },
    opts.environment,
  ).onDismiss(() => {
    offKeys();
    opts.onClose?.();
  });
  input.focus();
  input.selectAll();
  return handle;
}

/** A one-line note where a prompt would open ("count belongs to List…"):
 *  gone on Escape, a click elsewhere, or after a few seconds. */
export function notePopover(opts: {
  anchor: { left: number; top: number; right: number; bottom: number };
  environment: UiEnvironment;
  text: string;
  onClose?(): void;
}): Popover {
  const content = new Box()
    .p(8)
    .maxW(420)
    .background(windowColor())
    .border(fg(0.35))
    .shadow(fg(0.3), 0, 4, 14)
    .ariaLabel(opts.text)
    .child(new Text(opts.text).size(13));
  const offKeys = pushHandler("wren-note", (e) => {
    if (e.key !== "Escape") return false;
    handle.close();
    return true;
  });
  const handle = openPopover(
    {
      anchor: opts.anchor,
      content,
      placement: "bottom-start",
      band: "menu",
    },
    opts.environment,
  ).onDismiss(() => {
    offKeys();
    opts.onClose?.();
  });
  setTimeout(() => {
    handle.close();
  }, 4000);
  return handle;
}

// ── References ─────────────────────────────────────────────────────────────

export interface ReferencesViewOptions {
  readonly unitLabel: (unit: string) => string;
  /** Show a reference: `focus` false keeps the keyboard in the list (a
   *  click, an arrow); true hands it to the editor (Enter, double-click). */
  reveal(reference: SymbolReference, focus: boolean): void;
  /** Ask again for a symbol's references (the service's `referencesOf`):
   *  after the program changes (an edit, an undo) the list is re-asked, so
   *  its rows never point at lines that moved. Absent: the list stays as
   *  it was shown. */
  query?(symbol: SymbolInfo): ReferencesResult;
}

/** How long the program must be still before a shown list is re-asked. */
const REFRESH_DELAY_MS = 150;

export interface ReferencesView {
  readonly root: Box;
  show(result: ReferencesResult | null): void;
  /** The program changed: re-ask the shown list (debounced). A symbol no
   *  longer in the program empties it with a note. */
  programChanged(): void;
  /** Go to the row last selected (Enter where the key stack is not the
   *  tree's); false when none is. */
  activateSelected(): boolean;
}

const MAX_LINE = 90;

export function createReferencesView(opts: ReferencesViewOptions): ReferencesView {
  const current = signal<ReferencesResult | null>(null);
  /** The name of a symbol the program no longer has (after an undo). */
  const gone = signal<string | null>(null);
  const byId = new Map<string, SymbolReference>();
  let selected: SymbolReference | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  const heading = computed(() => {
    const r = current.get();
    const lost = gone.get();
    if (lost) return `${lost} is no longer in the program — Find All References (Shift+F12) again.`;
    if (!r) return "Find All References (Shift+F12) on a name lists every place it is used.";
    const n = r.references.length;
    const files = new Set(r.references.map((x) => x.unit)).size;
    const where = r.symbol.definition?.kind === "provider" ? " · declared in the designer" : "";
    return `${r.symbol.name} — ${String(n)} ${n === 1 ? "reference" : "references"} in ${String(files)} ${files === 1 ? "file" : "files"}${where}`;
  });
  const tree = new Tree().grow().minH(0);
  const nodes = computed((): TreeNode[] => {
    const r = current.get();
    byId.clear();
    if (!r) return [];
    const groups = new Map<string, SymbolReference[]>();
    for (const ref of r.references) {
      let list = groups.get(ref.unit);
      if (!list) groups.set(ref.unit, (list = []));
      list.push(ref);
    }
    return [...groups].map(([unit, refs]) => ({
      id: `u:${unit}`,
      label: opts.unitLabel(unit),
      icon: "file-text",
      count: refs.length,
      children: refs.map((ref, i) => {
        const id = `r:${unit}:${String(i)}`;
        byId.set(id, ref);
        const text = ref.lineText.trim();
        const shown = text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text;
        const note = ref.declaration ? " — declaration" : ref.possible ? " — untyped send" : "";
        return {
          id,
          label: `${String(ref.line)}: ${shown}${note}`,
          icon: ref.declaration ? "flag" : "arrow-right",
          muted: ref.possible,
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
      const ref = kind === "leaf" ? byId.get(id) : undefined;
      selected = ref ?? null;
      if (ref) opts.reveal(ref, false);
    })
    .onActivate((id) => {
      const ref = byId.get(id);
      if (ref) opts.reveal(ref, true);
    });
  const root = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("References")
    .children([
      new Text("").bindText(heading).size(12).foreground(fg(0.7)).padX(6).padY(4).flexNone(),
      tree,
    ]);
  /** The places a result lists, for telling a real change from none. */
  const places = (r: ReferencesResult) =>
    r.references
      .map((x) => `${x.unit}:${String(x.start)}:${String(x.end)}:${x.lineText}`)
      .join("\n");
  function refresh(): void {
    const r = current.get();
    if (!r || !opts.query) return;
    const next = opts.query(r.symbol);
    if (next.references.length === 0) {
      selected = null;
      gone.set(r.symbol.name);
      current.set(null);
      return;
    }
    if (places(next) === places(r)) return;
    selected = null;
    current.set(next);
  }
  root.own(() => {
    if (refreshTimer) clearTimeout(refreshTimer);
  });
  return {
    root,
    show(result) {
      selected = null;
      gone.set(null);
      current.set(result);
    },
    programChanged() {
      if (!current.get() || !opts.query) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
      }, REFRESH_DELAY_MS);
    },
    activateSelected() {
      if (!selected) return false;
      opts.reveal(selected, true);
      return true;
    },
  };
}

/** Find All References where there is no room for a panel (Slide's button
 *  script dialog): the same list, in a popover under the caret. */
export function referencesPopover(opts: {
  anchor: { left: number; top: number; right: number; bottom: number };
  environment: UiEnvironment;
  result: ReferencesResult;
  unitLabel: (unit: string) => string;
  reveal(reference: SymbolReference, focus: boolean): void;
  onClose?(): void;
}): Popover {
  let handle: Popover | null = null;
  const view = createReferencesView({
    unitLabel: opts.unitLabel,
    reveal(ref, focus) {
      opts.reveal(ref, focus);
      if (focus) handle?.close();
    },
  });
  view.show(opts.result);
  // Above a dialog's Enter-is-OK (Slide's button script): Enter goes to the
  // selected row, Escape closes the list.
  const offKeys = pushHandler(
    "wren-references",
    (e) => {
      if (e.key === "Enter") return view.activateSelected() || true;
      if (e.key === "Escape") {
        handle?.close();
        return true;
      }
      return false;
    },
    { keys: ["Enter", "Escape"] },
  );
  const content = new Box()
    .flexCol()
    .w(420)
    .h(220)
    .background(windowColor())
    .border(fg(0.35))
    .shadow(fg(0.3), 0, 4, 14)
    .child(view.root);
  handle = openPopover(
    {
      anchor: opts.anchor,
      content,
      placement: "bottom-start",
      band: "menu",
    },
    opts.environment,
  ).onDismiss(() => {
    offKeys();
    opts.onClose?.();
  });
  return handle;
}
