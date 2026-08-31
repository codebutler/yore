// Tasks view — the to-do UI built on the sdk/gui toolkit (no template.html, no
// style.css). The model stays in store.ts / dates.ts; this file bridges the
// store's change callback to signals and renders fluent widgets against them.

import { Window, signal, computed, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import {
  RBox,
  RButton,
  RIcon,
  RInput,
  RLabel,
  RListRow,
  RSegmented,
  RStatusBar,
  bindKeyed,
  bindRetained,
  rAccent,
  rForeground,
  rTransparent,
  rWarning,
  type PressSample,
} from "../../../sdk/gui/retained-widgets.ts";
import { RetainedHost } from "../../../sdk/gui/retained-host.ts";
import type { ThemeColor } from "../../../sdk/platform/renderer/types.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";

import {
  getAllSync,
  getTask,
  createTask,
  updateTask,
  setDone,
  deleteTask,
  clearCompleted,
  onChange,
  watchVfs,
} from "./store.ts";
import type { Task } from "./store.ts";
import { toDateStr, addDays, formatDue, dueClass } from "./dates.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";
import { promptDate } from "../../dialog.ts";
import { now } from "../../time.ts";
import { isMobile } from "../../mobile.ts";

type Filter = "all" | "active" | "done";
const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "done", label: "Completed" },
];

function matches(filter: Filter, t: Task): boolean {
  if (filter === "active") return !t.done;
  if (filter === "done") return !!t.done;
  return true;
}
function compare(a: Task, b: Task): number {
  if (!!a.done !== !!b.done) return a.done ? 1 : -1;
  if (a.done) return (b.completedAt || 0) - (a.completedAt || 0);
  if (a.due && b.due) {
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
  } else if (a.due) return -1;
  else if (b.due) return 1;
  return (a.createdAt || 0) - (b.createdAt || 0);
}

export interface TasksView {
  focusInput(): void;
  dispose(): void;
}

// The tasks View: a setup function run once under one Solid ownership root, so
// every binding/effect/each()-row scope and the store subscription auto-dispose
// together via `dispose`. Returns the root window + a focusInput handle.
function tasksView(cx: ViewCx): { root: Window; focusInput: () => void } {
  // ── model → signals ──
  const items = signal<Task[]>([]);
  const filter = signal<Filter>("all");
  const editing = signal<string | null>(null);
  const draft = signal("");
  const refresh = (): void => items.set(getAllSync().slice());

  // Filter/sort only depend on the items + filter — NOT on `editing`. Toggling
  // edit mode swaps one row's cell locally (see renderRow's bindWidget), so the
  // list itself doesn't rebuild.
  const visible = computed(() =>
    items
      .get()
      .filter((t) => matches(filter.get(), t))
      .sort(compare),
  );
  const remaining = computed(() => items.get().filter((t) => !t.done).length);
  const doneCount = computed(() => items.get().length - remaining.get());

  // ── actions ──
  const log = (label: string) => (e: unknown) => console.error(`[tasks] ${label}:`, e);
  function addFromInput(): void {
    const text = draft.get().trim();
    if (!text) return;
    addInput.clearValue();
    draft.set("");
    if (filter.get() === "done") filter.set("all");
    createTask({ text }).catch(log("create"));
  }
  // User verbs are ACTIONS — one name the toolbar button, the input's Enter,
  // and scripting all dispatch.
  cx.action("add-task", addFromInput);
  cx.action("clear-completed", () => void clearCompleted().catch(log("clear")));

  function commitEdit(id: string, value: string): void {
    if (editing.get() !== id) return; // already handled (e.g. blur after rebuild)
    editing.set(null);
    const v = value.trim();
    const cur = getTask(id) as Task | undefined;
    if (!v) {
      deleteTask(id).catch(log("delete"));
    } else if (cur && v !== cur.text) {
      updateTask(id, { text: v }).catch(log("rename"));
    }
  }
  function setDue(id: string, due: string | null): void {
    updateTask(id, { due }).catch(log("set due"));
  }
  function openDueMenu(id: string, at: PressSample): void {
    const t = getTask(id) as Task | undefined;
    if (!t) return;
    const today = now();
    const menu: Array<{ label?: string; action?: () => void; separator?: boolean }> = [
      { label: "Today", action: () => setDue(id, toDateStr(today)) },
      { label: "Tomorrow", action: () => setDue(id, toDateStr(addDays(today, 1))) },
      { label: "Next Week", action: () => setDue(id, toDateStr(addDays(today, 7))) },
      { label: "Pick a Date…", action: () => void pickDate(id) },
      ...(t.due
        ? [{ separator: true }, { label: "Clear Due Date", action: () => setDue(id, null) }]
        : []),
    ];
    // Anchor under the due chip: its bottom-left, from the click's bounds.
    openMenu({ x: at.bounds.left, y: at.bounds.bottom, items: menu });
  }
  async function pickDate(id: string): Promise<void> {
    const t = getTask(id) as Task | undefined;
    const picked = await promptDate({
      title: "Due Date",
      defaultValue: t?.due || toDateStr(now()),
      okLabel: "Set",
    });
    if (picked != null) setDue(id, picked || null);
  }

  // ── widgets ──
  const addInput = new RInput()
    .placeholder("Add a task…")
    .maxLen(500)
    .ariaLabel("New task")
    .autocomplete("off")
    .autocapitalize("sentences")
    .spellcheck(false)
    .onValue((v) => draft.set(v))
    .onEnter(cx.listener(() => cx.dispatch("add-task")));
  const addBtn = new RButton()
    .h(26)
    .minW(30)
    .padX(6)
    .padY(0)
    .ariaLabel("Add task")
    .tooltip("Add task")
    .child(new RIcon("plus").w(14).h(14))
    .bindDisabled(computed(() => draft.get().trim() === ""))
    .onClick(cx.listener(() => cx.dispatch("add-task")));
  const toolbar = new RBox().flexRow().gap(6).p(6).child(addInput.grow()).child(addBtn);

  const filterBar = new RSegmented(
    FILTERS.map(({ id, label }) => ({ value: id, label })),
    filter,
  );

  const rows = bindKeyed(
    new RBox(),
    visible,
    (task) => task,
    (task) => renderRow(task),
  );
  const listWrap = new RBox("scroll-region")
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .scrollY()
    .child(rows)
    .child(
      new RBox("empty-state")
        .italic()
        .bindText(computed(() => emptyText(filter.get(), items.get().length)))
        .bindVisible(computed(() => visible.get().length === 0)),
    );

  const status = new RStatusBar()
    .gap(6)
    .child(new RLabel().bindText(computed(() => countText(remaining.get(), items.get().length))))
    .child(new RBox().grow())
    .child(
      new RButton()
        .text("Clear Completed")
        .h(20)
        .padX(8)
        .size(13)
        .bindVisible(computed(() => doneCount.get() > 0))
        .onClick(cx.listener(() => cx.dispatch("clear-completed"))),
    );

  const retainedRoot = new RBox("window")
    .fill()
    .flexCol()
    .child(toolbar)
    .child(filterBar)
    .child(listWrap)
    .child(status);
  const win = new Window(cx.chrome).fill().child(new RetainedHost(retainedRoot).fill());

  // A row is one expression: toggle · (editor when editing, else label) · due ·
  // delete, built on the canonical `ListRow` shell (leading = toggle, trailing
  // = delete). `.group()` makes the row a hover group so the reveal
  // affordances brighten on row hover. The middle cell is a reactive slot
  // keyed on this row's own `isEditing` — toggling edit mode swaps only that
  // cell, and only for the affected row (the computed's value changes for no
  // one else).
  function renderRow(t: Task): RBox {
    const isEditing = computed(() => editing.get() === t.id);
    return new RListRow()
      .child(toggleView(t))
      .child(
        bindRetained(() => (isEditing.get() ? editorView(t) : labelView(t)))
          .grow()
          .minW(0),
      )
      .child(dueView(t))
      .child(deleteView(t));
  }

  function toggleView(t: Task): RButton {
    return new RButton("ghost-button")
      .p(0)
      .size(18)
      .w(22)
      .h(22)
      .color(t.done ? rAccent() : rForeground(0.7))
      .semantics({ role: "checkbox", checked: !!t.done })
      .tooltip(t.done ? "Mark as not done" : "Mark as done")
      .child(new RIcon(t.done ? "checkbox-on" : "checkbox").w(16).h(16))
      .onClick(() => void setDone(t.id, !t.done).catch(log("toggle")));
  }

  function labelView(t: Task): RLabel {
    const label = new RLabel()
      .grow()
      .minW(0)
      .size(16)
      .lineHeight(1.3)
      .wrapAnywhere()
      .cursor("text")
      .text(t.text)
      .tooltip("Double-click to edit")
      .onDoubleClick(() => editing.set(t.id));
    if (t.done) label.strike().color(rForeground(0.45));
    return label;
  }

  function editorView(t: Task): RInput {
    // The commit handlers get the input's value from the event (GPUI-style),
    // so the view stays a single expression with no element self-reference.
    return new RInput()
      .h(24)
      .value(t.text)
      .maxLen(500)
      .ariaLabel("Edit task")
      .onEnter((v) => commitEdit(t.id, v))
      .onEscape(() => editing.set(null))
      .onBlurValue((v) => commitEdit(t.id, v))
      .autofocus();
  }

  function deleteView(t: Task): RButton {
    return new RButton("ghost-button")
      .opacity(0.55)
      .padX(4)
      .size(16)
      .color(rForeground(0.5))
      .ariaLabel("Delete task")
      .tooltip("Delete task")
      .child(new RIcon("trash").w(14).h(14))
      .onClick(() => void deleteTask(t.id).catch(log("delete")));
  }

  function dueView(t: Task): RButton {
    const today = toDateStr(now());
    const [bgC, fgC] = t.due
      ? dueColors(dueClass(t.due, today))
      : [rTransparent(), rForeground(0.7)];
    // The click carries its own bounds (GPUI-style), so the menu anchors from
    // the event — no held element reference.
    const button = new RButton("ghost-button")
      .rounded(3)
      .padX(6)
      .padY(2)
      .size(14)
      .bg(bgC)
      .color(fgC);
    if (t.due) {
      button.nowrap().text(formatDue(t.due, today)).tooltip(`Due ${t.due} — click to change`);
    } else {
      button.opacity(0.55).size(16).tooltip("Set due date").child(new RIcon("clock").w(14).h(14));
    }
    return button.onClick((e) => openDueMenu(t.id, e));
  }

  // ── wire the store (auto-disposed with the View's ownership scope) ──
  onCleanup(onChange(refresh));
  watchVfs();
  refresh();

  return {
    root: win,
    focusInput: () => {
      if (!isMobile()) addInput.focus();
    },
  };
}

// Public contract stays { focusInput, dispose }; index.ts is unchanged. mountView
// runs tasksView under one ownership root, so `dispose` tears down every binding,
// effect, each()-row scope, and the store subscription at once.
export function buildTasksView(chrome: WindowChrome): TasksView {
  const { focusInput, dispose } = mountView(chrome, tasksView);
  return { focusInput, dispose };
}

function emptyText(filter: Filter, total: number): string {
  if (filter === "active")
    return total > 0 ? "Nothing to do — nice work." : "No tasks yet. Add one above.";
  if (filter === "done") return "No completed tasks yet.";
  return "No tasks yet. Add one above.";
}
function countText(remaining: number, total: number): string {
  if (remaining === 0) return total === 0 ? "No tasks" : "All done";
  return `${remaining} ${remaining === 1 ? "item" : "items"} left`;
}
// Due-chip [background, foreground] by relative-date class.
function dueColors(cls: string): [ThemeColor, ThemeColor] {
  if (cls === "is-overdue") return [rWarning(0.16), rWarning()];
  if (cls === "is-today") return [rAccent(0.18), rAccent()];
  return [rAccent(0.12), rForeground(0.9)];
}
