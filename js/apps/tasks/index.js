// Tasks — a to-do list with optional due dates and a reminder tray badge.
// Single window (singleton); tasks persist as one JSON record per task in
// the VFS under /Home/Library/Tasks (see store.js). Filter tabs (All /
// Active / Completed), inline rename, and a due-date menu round it out.

import { createMutable, onCleanup } from "solid-js";
import { defineApp, importCss, h, VStack, Box, TextField } from "pc-ui";

const styleSheet = importCss(import.meta.url, "./style.css");

import { onMount } from "solid-js";
import { isMobile } from "../../mobile.js";
import { toggleAppVisibility } from "../../app-registry.js";
import { openMenu } from "../../menu.js";
import { customDialog } from "../../dialog.js";
import { now } from "../../time.js";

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

  // cb-tabs ref so addFromInput can flip the active tab when bouncing
  // off the Completed filter on add.
  let tabsEl = null;

  return VStack(
    { className: "tasks-body" },
    // Toolbar: new-task input + add button.
    h(
      "cb-toolbar",
      { class: "tasks-toolbar" },
      TextField({
        className: "tasks-input",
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
      h(
        "button",
        {
          class: "tasks-add-btn",
          title: "Add task",
          "aria-label": "Add task",
          disabled: () => s.input.trim() === "",
          onClick: addFromInput,
        },
        h("span", { class: "px-icon px-plus" }),
      ),
    ),

    // Filter tabs. cb-tabs dispatches `tab-change` with detail.value;
    // we mirror to s.filter.
    h(
      "cb-tabs",
      {
        class: "tasks-filter",
        ref: (el) => {
          tabsEl = el;
          // Custom-element events don't wire through setAttribute /
          // node.on<lower>; subscribe explicitly.
          el.addEventListener("tab-change", (e) => (s.filter = e.detail.value));
        },
      },
      h("cb-tab", { value: "all", active: true }, "All"),
      h("cb-tab", { value: "active" }, "Active"),
      h("cb-tab", { value: "done" }, "Completed"),
    ),

    // List wrap. The function child below the <ul> is the only child of
    // ul, so Solid's universal-renderer slot markers don't conflict with
    // later siblings (which is why we can't pair a function-child with
    // adjacent statics in one parent).
    Box(
      { className: "tasks-list-wrap" },
      h("ul", { class: "tasks-list" }, () =>
        visible().map((t) => renderRow(t, s, { commitEdit, cancelEdit, openDueMenu })),
      ),
      h("cb-empty", {
        class: "tasks-empty",
        "data-overlay": true,
        hidden: () => visible().length > 0,
        text: () => emptyText(s),
      }),
    ),

    // Statusbar: count + clear-completed button.
    h(
      "cb-statusbar",
      { class: "tasks-status" },
      h("span", { class: "tasks-count cb-selectable" }, () => countText(s)),
      h("span", { class: "tasks-spacer" }),
      h(
        "button",
        {
          class: "tasks-clear",
          hidden: () => s.tasks.filter((t) => t.done).length === 0,
          onClick: () => clearCompleted().catch((e) => console.error("[tasks] clear:", e)),
        },
        "Clear Completed",
      ),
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
  const li = document.createElement("li");
  li.className = "task-row";
  li.dataset.id = t.id;
  if (t.done) li.dataset.done = "";

  // Toggle button (checkbox-shaped icon).
  const toggle = document.createElement("button");
  toggle.className = "task-toggle";
  toggle.setAttribute("role", "checkbox");
  toggle.setAttribute("aria-checked", String(!!t.done));
  toggle.title = t.done ? "Mark as not done" : "Mark as done";
  toggle.innerHTML = `<span class="px-icon ${t.done ? "px-checkbox-on" : "px-checkbox"}"></span>`;
  toggle.addEventListener("click", () => {
    setDone(t.id, !t.done).catch((err) => console.error("[tasks] toggle:", err));
  });
  li.appendChild(toggle);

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
    li.appendChild(inp);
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
    li.appendChild(text);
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
    due.innerHTML = '<span class="px-icon px-clock"></span>';
    due.title = "Set due date";
  }
  due.addEventListener("click", () => actions.openDueMenu(t.id, due));
  li.appendChild(due);

  // Delete.
  const del = document.createElement("button");
  del.className = "task-delete";
  del.title = "Delete task";
  del.setAttribute("aria-label", "Delete task");
  del.innerHTML = '<span class="px-icon px-trash"></span>';
  del.addEventListener("click", () => {
    deleteTask(t.id).catch((err) => console.error("[tasks] delete:", err));
  });
  li.appendChild(del);

  return li;
}

export const { create } = defineApp({
  id: "tasks",
  title: "Tasks",
  size: [380, 480],
  minWidth: 300,
  minHeight: 260,
  noResize: false,
  noMaximize: false,
  styles: [styleSheet],
  component: Tasks,
});
