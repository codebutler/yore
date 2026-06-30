// Tasks view — the to-do UI built on the sdk/gui toolkit (no template.html, no
// style.css). The model stays in store.js / dates.js; this file bridges the
// store's change callback to signals and renders fluent widgets against them.

import {
  Window,
  Box,
  Label,
  Button,
  Input,
  Icon,
  each,
  signal,
  computed,
  accent,
  fg,
  warn,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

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
} from "./store.js";
import { toDateStr, addDays, formatDue, dueClass } from "./dates.js";
import { openMenu } from "../../menu.js";
import { tooltip } from "../../tooltip.js";
import { customDialog } from "../../dialog.js";
import { now } from "../../time.js";
import { isMobile } from "../../mobile.js";

interface Task {
  id: string;
  text: string;
  done?: boolean;
  due?: string | null;
  createdAt?: number;
  completedAt?: number;
}
type Filter = "all" | "active" | "done";

interface CbWin {
  setTitle(title: string): void;
}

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

export function buildTasksView(chrome: WindowChrome, win: CbWin): TasksView {
  // ── model → signals ──
  const items = signal<Task[]>([]);
  const filter = signal<Filter>("all");
  const editing = signal<string | null>(null);
  const draft = signal("");
  const refresh = (): void => items.set(getAllSync().slice());

  // Reading `editing` makes the row list rebuild when edit mode toggles (the
  // editing row swaps its text for an input).
  const visible = computed(() => {
    editing.get();
    return items
      .get()
      .filter((t) => matches(filter.get(), t))
      .sort(compare);
  });
  const remaining = computed(() => items.get().filter((t) => !t.done).length);
  const doneCount = computed(() => items.get().length - remaining.get());

  // ── actions ──
  const log = (label: string) => (e: unknown) => console.error(`[tasks] ${label}:`, e);
  function addFromInput(): void {
    const text = draft.get().trim();
    if (!text) return;
    addInput.clear();
    draft.set("");
    if (filter.get() === "done") filter.set("all");
    createTask({ text }).catch(log("create"));
  }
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
  function openDueMenu(id: string, anchor: HTMLElement): void {
    const t = getTask(id) as Task | undefined;
    if (!t) return;
    const today = now();
    const menu: Array<{ label?: string; action?: () => void; separator?: boolean }> = [
      { label: "Today", action: () => setDue(id, toDateStr(today)) },
      { label: "Tomorrow", action: () => setDue(id, toDateStr(addDays(today, 1))) },
      { label: "Next Week", action: () => setDue(id, toDateStr(addDays(today, 7))) },
      { label: "Pick a Date…", action: () => void pickDate(id) },
    ];
    if (t.due) {
      menu.push({ separator: true }, { label: "Clear Due Date", action: () => setDue(id, null) });
    }
    const r = anchor.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom, items: menu });
  }
  async function pickDate(id: string): Promise<void> {
    const t = getTask(id) as Task | undefined;
    const body = document.createElement("div");
    body.style.cssText = "display:flex;justify-content:center;padding:4px 0;";
    const field = document.createElement("input");
    field.type = "date";
    field.style.cssText =
      "background:var(--bg-input);color:rgb(var(--c-fg));border:1px solid rgb(var(--c-accent) / 0.5);" +
      "font-family:'VT323', monospace;font-size:16px;padding:4px 8px;";
    field.value = t?.due || toDateStr(now());
    body.appendChild(field);
    setTimeout(() => field.focus(), 0);
    const ok = await customDialog({ title: "Due Date", body, okLabel: "Set", parent: win });
    if (ok) setDue(id, field.value || null);
  }

  // ── widgets ──
  const addInput = new Input()
    .placeholder("Add a task…")
    .maxLen(500)
    .attr("aria-label", "New task")
    .attr("autocomplete", "off")
    .attr("autocapitalize", "sentences")
    .attr("spellcheck", "false")
    .onInput((v) => draft.set(v))
    .onEnter(addFromInput);
  const addBtn = new Button()
    .h(26)
    .minW(30)
    .padX(6)
    .padY(0)
    .attr("aria-label", "Add task")
    .tap((el) => tooltip(el, "Add task"))
    .child(new Icon("plus"))
    .bindDisabled(computed(() => draft.get().trim() === ""))
    .onClick(addFromInput);
  const toolbar = new Box().flexRow().gap(6).p(6).child(addInput).child(addBtn);

  const filterBar = new Box()
    .flexRow()
    .justify("center")
    .borderBottom(accent(0.25))
    .children(
      (["all", "active", "done"] as Filter[]).map((f) =>
        new Button()
          .text(f === "all" ? "All" : f === "active" ? "Active" : "Completed")
          .bg("transparent")
          .border("transparent")
          .rounded(0)
          .padX(14)
          .padY(5)
          .active(computed(() => filter.get() === f))
          .onClick(() => filter.set(f)),
      ),
    );

  const listWrap = new Box()
    .relative()
    .grow()
    .scrollY()
    .child(each(visible, (t) => renderRow(t)))
    .child(
      new Label()
        .absolute()
        .inset(0)
        .flexCol()
        .items("center")
        .justify("center")
        .p(20)
        .align("center")
        .color(fg(0.5))
        .italic()
        .noPointer()
        .bindText(computed(() => emptyText(filter.get(), items.get().length)))
        .bindVisible(computed(() => visible.get().length === 0)),
    );

  const status = new Box()
    .flexRow()
    .gap(6)
    .padX(10)
    .h(26)
    .borderTop(accent(0.2))
    .bg(accent(0.04))
    .size(14)
    .color(fg(0.7))
    .child(
      new Label()
        .cls("cb-selectable")
        .bindText(computed(() => countText(remaining.get(), items.get().length))),
    )
    .child(new Box().grow())
    .child(
      new Button()
        .text("Clear Completed")
        .h(20)
        .padX(8)
        .size(13)
        .bindVisible(computed(() => doneCount.get() > 0))
        .onClick(() => clearCompleted().catch(log("clear"))),
    );

  new Window(chrome)
    .flexCol()
    .fill()
    .boxBorder()
    .bg(bgWindow())
    .color(fg())
    .child(toolbar)
    .child(filterBar)
    .child(listWrap)
    .child(status);

  function renderRow(t: Task): Box {
    const row = new Box().row().flexRow().gap(8).padY(5).padX(8).borderBottom(accent(0.12));

    row.child(
      new Button()
        .bg("transparent")
        .border("transparent")
        .p(0)
        .size(18)
        .w(22)
        .h(22)
        .color(t.done ? accent() : fg(0.7))
        .attr("role", "checkbox")
        .attr("aria-checked", String(!!t.done))
        .tap((el) => tooltip(el, t.done ? "Mark as not done" : "Mark as done"))
        .child(new Icon(t.done ? "checkbox-on" : "checkbox"))
        .onClick(() => setDone(t.id, !t.done).catch(log("toggle"))),
    );

    if (editing.get() === t.id) {
      const edit = new Input()
        .h(24)
        .value(t.text)
        .maxLen(500)
        .attr("aria-label", "Edit task")
        .onEnter(() => commitEdit(t.id, edit.getValue()))
        .onEscape(() => editing.set(null))
        .onBlur(() => commitEdit(t.id, edit.getValue()))
        .autofocus();
      row.child(edit);
    } else {
      const label = new Label()
        .grow()
        .minW(0)
        .size(16)
        .lineHeight(1.3)
        .wrapAnywhere()
        .cursor("text")
        .text(t.text)
        .tap((el) => tooltip(el, "Double-click to edit"))
        .on("dblclick", () => editing.set(t.id));
      if (t.done) label.strike().color(fg(0.45));
      row.child(label);
    }

    row.child(renderDue(t));

    row.child(
      new Button()
        .reveal()
        .bg("transparent")
        .border("transparent")
        .padX(4)
        .size(16)
        .color(fg(0.5))
        .attr("aria-label", "Delete task")
        .tap((el) => tooltip(el, "Delete task"))
        .child(new Icon("trash"))
        .onClick(() => deleteTask(t.id).catch(log("delete"))),
    );
    return row;
  }

  function renderDue(t: Task): Button {
    const today = toDateStr(now());
    const btn = new Button()
      .bg("transparent")
      .border("transparent")
      .rounded(3)
      .padX(6)
      .padY(2)
      .size(14);
    if (t.due) {
      const cls = dueClass(t.due, today);
      const [bgC, fgC] =
        cls === "is-overdue"
          ? [warn(0.16), warn()]
          : cls === "is-today"
            ? [accent(0.18), accent()]
            : [accent(0.12), fg(0.9)];
      btn.bg(bgC).color(fgC).nowrap().text(formatDue(t.due, today));
      tooltip(btn.el, `Due ${t.due} — click to change`);
    } else {
      btn.reveal().size(16).color(fg(0.7)).child(new Icon("clock"));
      tooltip(btn.el, "Set due date");
    }
    btn.onClick((e) => openDueMenu(t.id, (e.currentTarget as HTMLElement) || btn.el));
    return btn;
  }

  // ── wire the store ──
  const unsub = onChange(refresh);
  watchVfs();
  refresh();

  return {
    focusInput() {
      if (!isMobile()) addInput.focus();
    },
    dispose() {
      try {
        unsub?.();
      } catch {
        /* already gone */
      }
    },
  };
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
