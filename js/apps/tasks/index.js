// Tasks — a to-do list with optional due dates and a reminder tray badge.
// Single window (singleton); tasks persist as one JSON record per task in
// the VFS under /Home/Library/Tasks (see store.js). Filter tabs (All /
// Active / Completed), inline rename, and a due-date menu round it out.

import { createMutable, onCleanup } from "solid-js";
import {
  defineApp,
  VStack,
  Box,
  TextField,
  Tabs,
  Toolbar,
  Statusbar,
  Empty,
  Button,
  Label,
  Icon,
} from "pc-ui";

import { onMount } from "solid-js";
import { isMobile } from "../../mobile.js";
import { toggleAppVisibility } from "../../app-registry.js";
import { openMenu } from "../../menu.js";
import { customDialog } from "../../dialog.js";
import { now } from "../../time.js";
import { createIconSpan } from "../../lib/pc-ui-recipes/icon.js";

import {
  loadAll,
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
import { ensureTray } from "./tray.js";
import { toDateStr, addDays, formatDue, dueClass } from "./dates.js";

// Inline style objects for the JSX-level widget composition. Per-row
// imperatively-built elements (.task-row / .task-toggle / .task-text /
// .task-edit / .task-due / .task-delete) carry the per-shadow rules
// declared in TASKS_ROW_CSS below — those classes are still set by
// renderRow() so per-state branches (`.task-row[data-done]`,
// `.task-due.has-due`, etc.) keep being one stylesheet rule, not a
// JS branch invoked at every render.
const bodyStyle = {
  width: "100%",
  height: "100%",
  minWidth: 0,
  minHeight: 0,
  boxSizing: "border-box",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
};
const toolbarStyle = { gap: 6, padding: 6, alignItems: "center" };
const inputStyle = {
  flex: "1 1 auto",
  minWidth: 0,
  height: 26,
  padding: "0 8px",
  boxSizing: "border-box",
  background: "var(--bg-input)",
  color: "rgb(var(--c-fg))",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  fontSize: 16,
  "&::placeholder": { color: "rgb(var(--c-fg) / 0.45)" },
  "&:focus": { outline: "none", borderColor: "rgb(var(--c-accent) / 0.8)" },
};
const addBtnStyle = { height: 26, minWidth: 30 };
// Filter tab strip — centered + a hairline separator below.
const filterTabsStyle = {
  justifyContent: "center",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.25)",
};
const listWrapStyle = {
  position: "relative",
  flex: "1 1 auto",
  minHeight: 0,
  overflowY: "auto",
};
const listStyle = { listStyle: "none", margin: 0, padding: 0 };
const spacerStyle = { flex: "1 1 auto" };
const clearBtnStyle = {
  background: "var(--bg-button)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  color: "rgb(var(--c-fg))",
  padding: "0 8px",
  height: 20,
  fontSize: 13,
  "&:hover": { borderColor: "rgb(var(--c-accent) / 0.8)" },
};

// Per-shadow stylesheet for the imperatively-built row DOM. These rules
// are MORE convenient to maintain as a stylesheet than as JS branches:
//   - `:hover` pseudos can't be replicated with inline JS without a
//     pointer-event observer
//   - `[data-done]` parent → child cascades (line-through text, dimmed
//     due button) want CSS specificity, not n class flips per row
// The rules carry no `cb-window[app="tasks"]` prefix — the shadow
// boundary IS the scope. Adopted into each tasks window's shadow root
// via `defineApp({ styles: [...] })`.
const TASKS_ROW_CSS = `
.task-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.12);
}
.task-row:hover { background: rgb(var(--c-accent) / 0.06); }

.task-toggle {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  background: none;
  border: none;
  color: rgb(var(--c-fg) / 0.7);
  font-size: 18px;
}
.task-toggle:hover { color: rgb(var(--c-accent)); }
.task-row[data-done] .task-toggle { color: rgb(var(--c-accent)); }

.task-text {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 16px;
  line-height: 1.3;
  overflow-wrap: anywhere;
  cursor: var(--cursor-text);
}
.task-row[data-done] .task-text {
  text-decoration: line-through;
  color: rgb(var(--c-fg) / 0.45);
}

.task-edit {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  box-sizing: border-box;
  background: var(--bg-input);
  color: rgb(var(--c-fg));
  border: 1px solid rgb(var(--c-accent) / 0.6);
  font-size: 16px;
}
.task-edit:focus { outline: none; }

.task-due {
  flex: 0 0 auto;
  background: none;
  border: none;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.7);
  white-space: nowrap;
}
.task-due.has-due { background: rgb(var(--c-accent) / 0.12); color: rgb(var(--c-fg) / 0.9); }
.task-due.is-today { background: rgb(var(--c-accent) / 0.18); color: rgb(var(--c-accent)); }
.task-due.is-overdue { background: rgb(var(--c-warn) / 0.16); color: rgb(var(--c-warn)); }
.task-due.is-empty { opacity: 0.35; font-size: 16px; padding: 2px 4px; }
.task-row:hover .task-due.is-empty { opacity: 0.6; }
.task-due.is-empty:hover,
.task-due:focus-visible { opacity: 1; color: rgb(var(--c-accent)); }
.task-row[data-done] .task-due { opacity: 0.5; }

.task-delete {
  flex: 0 0 auto;
  background: none;
  border: none;
  padding: 2px 4px;
  font-size: 16px;
  color: rgb(var(--c-fg) / 0.5);
  opacity: 0.35;
}
.task-row:hover .task-delete { opacity: 0.7; }
.task-delete:hover,
.task-delete:focus-visible { opacity: 1; color: rgb(var(--c-warn)); }
`;
let _tasksRowSheet = null;
function tasksRowSheet() {
  if (_tasksRowSheet) return _tasksRowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(TASKS_ROW_CSS);
  } catch {
    sheet.replace(TASKS_ROW_CSS).catch(() => {});
  }
  _tasksRowSheet = sheet;
  return _tasksRowSheet;
}

function Tasks() {
  // Reactive state. The store owns the canonical task list (persistence
  // to VFS); we mirror snapshots into `s.tasks` on every onChange so
  // Solid effects re-run.
  const s = createMutable({
    tasks: getAllSync(),
    filter: "all", // 'all' | 'active' | 'done'
    editingId: null, // task id being inline-edited, or null
    input: "",
    today: toDateStr(now()),
  });

  const unsub = onChange(() => {
    s.tasks = getAllSync();
  });
  watchVfs();
  loadAll(); // fires onChange → s.tasks updates
  // Install the tray icon on first mount; ensureTray is idempotent
  // so subsequent show()s reuse it.
  onMount(() => ensureTray({ onClick: () => toggleAppVisibility("tasks") }));
  onCleanup(() => unsub?.());

  // Refresh `today` near midnight so the "Today / Tomorrow / Overdue"
  // badges flip without a manual reload. One-second tick is plenty —
  // formatDue is pure.
  const dayTick = setInterval(() => {
    const d = toDateStr(now());
    if (d !== s.today) s.today = d;
  }, 60_000);
  onCleanup(() => clearInterval(dayTick));

  function matchesFilter(t) {
    if (s.filter === "active") return !t.done;
    if (s.filter === "done") return t.done;
    return true;
  }
  function compare(a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.done) return (b.completedAt || 0) - (a.completedAt || 0);
    if (a.due && b.due) {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    } else if (a.due) return -1;
    else if (b.due) return 1;
    return (a.createdAt || 0) - (b.createdAt || 0);
  }
  const visible = () => s.tasks.filter(matchesFilter).sort(compare);

  // ── Handlers ─────────────────────────────────────────────────────────

  function addFromInput() {
    const text = s.input.trim();
    if (!text) return;
    s.input = "";
    // A new task is always active — bounce off the Completed filter so
    // the addition is visible.
    if (s.filter === "done") {
      s.filter = "all";
      if (tabsEl) tabsEl.value = "all";
    }
    createTask({ text }).catch((e) => console.error("[tasks] create:", e));
  }

  function setDue(id, due) {
    updateTask(id, { due }).catch((e) => console.error("[tasks] set due:", e));
  }
  function openDueMenu(id, anchor) {
    const t = getTask(id);
    if (!t) return;
    const today = now();
    /** @type {any[]} */
    const items = [
      { label: "Today", action: () => setDue(id, toDateStr(today)) },
      { label: "Tomorrow", action: () => setDue(id, toDateStr(addDays(today, 1))) },
      { label: "Next Week", action: () => setDue(id, toDateStr(addDays(today, 7))) },
      { label: "Pick a Date…", action: () => pickDate(id) },
    ];
    if (t.due) {
      items.push({ separator: true });
      items.push({ label: "Clear Due Date", action: () => setDue(id, null) });
    }
    const r = anchor.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom, items });
  }
  async function pickDate(id) {
    const t = getTask(id);
    const body = document.createElement("div");
    body.style.cssText = "display:flex;justify-content:center;padding:4px 0;";
    const input = document.createElement("input");
    input.type = "date";
    input.style.cssText =
      "background:var(--bg-input);color:rgb(var(--c-fg));" +
      "border:1px solid rgb(var(--c-accent) / 0.5);" +
      "font-family:'VT323', monospace;font-size:16px;padding:4px 8px;";
    input.value = t?.due || toDateStr(now());
    body.appendChild(input);
    setTimeout(() => input.focus(), 0);
    // Parent windowing for the dialog isn't threaded through pc-ui's
    // defineApp; the dialog still fires fine without it.
    const ok = await customDialog({
      title: "Due Date",
      body,
      okLabel: "Set",
    });
    if (!ok) return;
    setDue(id, input.value || null);
  }
  function commitEdit(id, value) {
    s.editingId = null;
    const val = value.trim();
    const cur = getTask(id);
    if (!val) {
      deleteTask(id).catch((e) => console.error("[tasks] delete:", e));
      return;
    }
    if (cur && val !== cur.text) {
      updateTask(id, { text: val }).catch((e) => console.error("[tasks] rename:", e));
    }
  }
  function cancelEdit() {
    s.editingId = null;
  }

  // ── Tree ─────────────────────────────────────────────────────────────

  // Tabs ref (the Tabs widget host) so addFromInput can flip the active
  // tab when bouncing off the Completed filter on add.
  let tabsEl = null;

  return VStack(
    { style: bodyStyle },
    // Toolbar: new-task input + add button.
    Toolbar(
      { style: toolbarStyle },
      TextField({
        style: inputStyle,
        placeholder: "Add a task…",
        maxLength: 500,
        ariaLabel: "New task",
        value: () => s.input,
        onInput: (v) => (s.input = v),
        onKeyDown: (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            addFromInput();
          }
        },
        autoFocus: !isMobile(),
      }),
      Button({
        style: addBtnStyle,
        title: "Add task",
        ariaLabel: "Add task",
        disabled: () => s.input.trim() === "",
        onClick: addFromInput,
        label: Icon({ name: "plus" }),
      }),
    ),

    // Filter tabs. The Tabs widget stamps the strip + button DOM and
    // wires the tab-change event subscription; we mirror its value into
    // s.filter via onChange.
    Tabs({
      style: filterTabsStyle,
      value: () => s.filter,
      onChange: (v) => {
        s.filter = v;
      },
      ref: (el) => {
        tabsEl = el;
      },
      items: [
        { value: "all", label: "All" },
        { value: "active", label: "Active" },
        { value: "done", label: "Completed" },
      ],
    }),

    // List wrap. The function child below the <ul> is the only child of
    // ul, so Solid's universal-renderer slot markers don't conflict with
    // later siblings (which is why we can't pair a function-child with
    // adjacent statics in one parent).
    Box(
      { style: listWrapStyle },
      VStack({ style: listStyle }, () =>
        visible().map((t) => renderRow(t, s, { commitEdit, cancelEdit, openDueMenu })),
      ),
      Empty({
        overlay: true,
        hidden: () => visible().length > 0,
        text: () => emptyText(s),
      }),
    ),

    // Statusbar: count + clear-completed button.
    Statusbar(
      {},
      Label({
        // Selectable so users can copy the count if needed (was
        // `className: "cb-selectable"` — same base.css rule, applied inline).
        style: { flex: "0 0 auto", userSelect: "text", WebkitUserSelect: "text" },
        text: () => countText(s),
      }),
      Box({ style: spacerStyle }),
      Button({
        style: clearBtnStyle,
        hidden: () => s.tasks.filter((t) => t.done).length === 0,
        onClick: () => clearCompleted().catch((e) => console.error("[tasks] clear:", e)),
        label: "Clear Completed",
      }),
    ),
  );
}

function countText(s) {
  const remaining = s.tasks.filter((t) => !t.done).length;
  if (remaining === 0) return s.tasks.length === 0 ? "No tasks" : "All done";
  return `${remaining} ${remaining === 1 ? "item" : "items"} left`;
}

function emptyText(s) {
  const total = s.tasks.length;
  if (s.filter === "active") {
    return total > 0 ? "Nothing to do — nice work." : "No tasks yet. Add one above.";
  }
  if (s.filter === "done") return "No completed tasks yet.";
  return "No tasks yet. Add one above.";
}

function renderRow(t, s, actions) {
  const row = document.createElement("div");
  row.className = "task-row";
  row.dataset.id = t.id;
  if (t.done) row.dataset.done = "";

  // Toggle button (checkbox-shaped icon).
  const toggle = document.createElement("button");
  toggle.className = "task-toggle";
  toggle.setAttribute("role", "checkbox");
  toggle.setAttribute("aria-checked", String(!!t.done));
  toggle.title = t.done ? "Mark as not done" : "Mark as done";
  toggle.replaceChildren(createIconSpan(t.done ? "checkbox-on" : "checkbox"));
  toggle.addEventListener("click", () => {
    setDone(t.id, !t.done).catch((err) => console.error("[tasks] toggle:", err));
  });
  row.appendChild(toggle);

  if (t.id === s.editingId) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "task-edit";
    inp.value = t.text;
    inp.maxLength = 500;
    inp.setAttribute("aria-label", "Edit task");
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        actions.commitEdit(t.id, inp.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        actions.cancelEdit();
      }
    });
    inp.addEventListener("blur", () => {
      // Only commit if still editing this id (re-renders during edit
      // would otherwise re-trigger commit on the stale input).
      if (s.editingId === t.id) actions.commitEdit(t.id, inp.value);
    });
    row.appendChild(inp);
    // Focus + place caret at end on next microtask, after attach.
    queueMicrotask(() => {
      inp.focus();
      const v = inp.value;
      inp.setSelectionRange(v.length, v.length);
    });
  } else {
    const text = document.createElement("span");
    text.className = "task-text";
    text.textContent = t.text;
    text.title = "Double-click to edit";
    text.addEventListener("dblclick", () => {
      s.editingId = t.id;
    });
    row.appendChild(text);
  }

  // Due-date button.
  const due = document.createElement("button");
  due.className = "task-due";
  if (t.due) {
    due.classList.add("has-due");
    const cls = dueClass(t.due, s.today);
    if (cls) due.classList.add(cls);
    due.textContent = formatDue(t.due, s.today);
    due.title = `Due ${t.due} — click to change`;
  } else {
    due.classList.add("is-empty");
    due.replaceChildren(createIconSpan("clock"));
    due.title = "Set due date";
  }
  due.addEventListener("click", () => actions.openDueMenu(t.id, due));
  row.appendChild(due);

  // Delete.
  const del = document.createElement("button");
  del.className = "task-delete";
  del.title = "Delete task";
  del.setAttribute("aria-label", "Delete task");
  del.replaceChildren(createIconSpan("trash"));
  del.addEventListener("click", () => {
    deleteTask(t.id).catch((err) => console.error("[tasks] delete:", err));
  });
  row.appendChild(del);

  return row;
}

export const { create } = defineApp({
  id: "tasks",
  title: "Tasks",
  size: [380, 480],
  minWidth: 300,
  minHeight: 260,
  noResize: false,
  noMaximize: false,
  // Per-shadow row CSS (.task-row + descendants); .filter(Boolean) drops
  // the null we'd get in a headless env without CSSStyleSheet support.
  styles: [tasksRowSheet()].filter(Boolean),
  component: Tasks,
});
