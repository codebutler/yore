// Wrench debugger (F18) — UI only: the Locals and Call Stack panels and the
// Quick Watch sheet. The stop itself, the values and their children come from
// the running program (runtime.ts's RunDebug, through index.ts); the rows and
// nodes are built by debug-model.ts.

import {
  Box,
  Button,
  CodeEditor,
  EmptyState,
  Tree,
  computed,
  effect,
  signal,
  untrack,
  foregroundColor as fg,
  type ReadSignal,
  type Signal,
  type TreeNode,
  type Window,
  Text,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { root as reactiveRoot } from "../../sdk/std/signal.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import type { WrenDebugVariable, WrenEvaluation, WrenValueRef } from "../../sdk/wren/index.ts";
import {
  localsNodes,
  refOfKey,
  stackRows,
  valueNode,
  typedValue,
  type StackRow,
} from "./debug-model.ts";
import type { RunPause } from "../../sdk/wren/runtime/runtime.ts";

export interface DebugPanelOpts {
  /** Break mode's stop, or null while running / in design. */
  readonly pause: ReadSignal<RunPause | null>;
  /** The frame Locals, the Immediate window and Watches look at. */
  readonly frame: Signal<number>;
  readonly unitName: (unit: string) => string;
  readonly children: (ref: WrenValueRef) => Promise<readonly WrenDebugVariable[]>;
  /** A Call Stack row was picked: show that frame's line. */
  readonly onFrame: (frame: number) => void;
}

/** A Tree over values whose children load when a node first opens. Nodes
 *  stay open across steps; their children are read again at each stop. */
function valueTree(
  label: string,
  nodes: (loaded: ReadonlyMap<string, readonly WrenDebugVariable[]>) => TreeNode[] | null,
  load: (key: string) => Promise<readonly WrenDebugVariable[]> | null,
  generation: ReadSignal<unknown>,
  /** Keys read at every stop whether or not a node shows them open. */
  always: () => readonly string[] = () => [],
): Tree {
  const loaded = signal<ReadonlyMap<string, readonly WrenDebugVariable[]>>(new Map());
  const open = signal<ReadonlySet<string>>(new Set());
  const tree = new Tree().grow().minH(0).ariaLabel(label);
  async function fetch(key: string, stamp: unknown): Promise<void> {
    const pending = load(key);
    if (!pending) return;
    const list = await pending.catch(() => null);
    if (!list || untrack(() => generation.get()) !== stamp) return;
    const next = new Map(loaded.get());
    next.set(key, list);
    loaded.set(next);
  }
  // A new stop: the old children are stale. Re-read the open ones, parents
  // before children (a child's path is longer).
  effect(() => {
    const stamp = generation.get();
    untrack(() => {
      loaded.set(new Map());
      const keys = [...always(), ...open.get()].sort(
        (a, b) => a.split("/").length - b.split("/").length,
      );
      void (async () => {
        for (const key of keys) await fetch(key, stamp);
      })();
    });
  });
  tree.onToggle((id, expanded) => {
    const next = new Set(open.get());
    if (expanded) next.add(id);
    else next.delete(id);
    open.set(next);
    if (expanded && !loaded.get().has(id))
      void fetch(
        id,
        untrack(() => generation.get()),
      );
  });
  effect(() => {
    const list = nodes(loaded.get()) ?? [];
    const expanded = open.get();
    untrack(() => tree.nodes(list).expanded([...expanded]));
  });
  return tree;
}

export function buildLocalsPanel(opts: DebugPanelOpts): Box {
  const tree = valueTree(
    "Locals",
    (loaded) => {
      const pause = opts.pause.get();
      return pause ? localsNodes(pause, opts.frame.get(), loaded) : null;
    },
    (key) => {
      const ref = refOfKey(key);
      return ref ? opts.children(ref) : null;
    },
    computed(() => [opts.pause.get(), opts.frame.get()]),
  );
  const empty = new EmptyState()
    .text("Locals show here when the program is stopped (Break, a breakpoint, a step).")
    .bindVisible(computed(() => opts.pause.get() === null));
  return new Box().flexCol().grow().minH(0).relative().ariaLabel("Locals").children([tree, empty]);
}

export function buildCallStackPanel(opts: DebugPanelOpts): Box {
  const rows = computed<readonly StackRow[]>(() => {
    const pause = opts.pause.get();
    return pause ? stackRows(pause, opts.unitName) : [];
  });
  const current = computed(() => `f${String(opts.frame.get())}`);
  const list = new ListView<string>()
    .noBorder()
    .bindRows(computed(() => rows.get().map((row) => ({ id: row.id, label: row.label }))))
    .bindValue(current)
    .onChange((id) => {
      const row = rows.get().find((r) => r.id === id);
      if (row?.frame === null || row?.frame === undefined) return;
      opts.frame.set(row.frame);
      opts.onFrame(row.frame);
    })
    .empty("The call stack shows here when the program is stopped.")
    .grow()
    .minH(0)
    .scrollY();
  return new Box().flexCol().grow().minH(0).ariaLabel("Call Stack").child(list);
}

export interface QuickWatchOpts {
  readonly parent: Window;
  readonly expression: string;
  readonly evaluate: (expression: string) => Promise<WrenEvaluation>;
  readonly children: (ref: WrenValueRef) => Promise<readonly WrenDebugVariable[]>;
  /** Give the expression editor the app's language service (completion
   *  and hover over the program and the stopped frame). */
  readonly wire?: (editor: CodeEditor) => void;
}

/** Quick Watch: evaluate an expression in the selected frame and expand its
 *  value. Resolves with the expression to add as a watch, or null. */
export async function openQuickWatch(opts: QuickWatchOpts): Promise<string | null> {
  // The sheet's bindings live until it closes.
  const { body, input, dispose } = reactiveRoot((dispose) => ({
    ...quickWatchBody(opts),
    dispose,
  }));
  try {
    // VB6's Quick Watch: Add Watch is the default button, Close (Escape)
    // leaves. Enter in the expression, or Evaluate, re-reads its value.
    const choice = await customDialog({
      title: "Quick Watch",
      body,
      okLabel: "Add Watch",
      cancelLabel: "Close",
      parent: opts.parent,
    }).result();
    return choice === true ? input.getValue().trim() || null : null;
  } finally {
    dispose();
  }
}

function quickWatchBody(opts: QuickWatchOpts): { body: Box; input: CodeEditor } {
  const result = signal<WrenEvaluation | null>(null);
  const stamp = signal(0);
  // A code editor's command line: Enter evaluates what is typed.
  const input = new CodeEditor()
    .language("wren")
    .commandLine()
    .doc(opts.expression)
    .grow()
    .minW(0)
    .onSubmit(() => void run());
  opts.wire?.(input);
  async function run(): Promise<void> {
    const expression = input.getValue().trim();
    if (!expression) return;
    result.set(await opts.evaluate(expression));
    stamp.set(stamp.get() + 1);
  }
  const value = new Text()
    .bindText(
      computed(() => {
        const r = result.get();
        if (!r) return "";
        if (!r.ok) return `${r.kind === "compile" ? "Compile" : "Runtime"} error: ${r.message}`;
        return typedValue(r.value.type, r.value.value);
      }),
    )
    .codeFont()
    .preWrap()
    .selectable();
  // The value's own children are the tree's top level ("r" is the value).
  const tree = valueTree(
    "Value",
    (loaded) => {
      const r = result.get();
      if (!r?.ok || !r.ref) return null;
      return (loaded.get("r") ?? []).map((child, i) => valueNode(`r/${String(i)}`, child, loaded));
    },
    (key) => {
      const r = untrack(() => result.get());
      if (!r?.ok || !r.ref) return null;
      const path = key.split("/").slice(1).map(Number);
      if (path.some((n) => !Number.isInteger(n))) return null;
      return opts.children({ root: r.ref.root, path: [...r.ref.path, ...path] });
    },
    stamp,
    () => {
      const r = untrack(() => result.get());
      return r?.ok && r.ref ? ["r"] : [];
    },
  )
    .flexNone()
    .h(160);
  const body = new Box()
    .flexCol()
    .gap(8)
    .w(460)
    .children([
      new Box()
        .flexRow()
        .gap(6)
        .children([input, new Button("Evaluate").onClick(() => void run())]),
      value,
      tree,
      new Text("Evaluating runs the code: a method or property the expression calls really runs.")
        .size(12)
        .foreground(fg(0.55)),
    ]);
  void run();
  return { body, input };
}
