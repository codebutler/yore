// Tasks — a to-do list with optional due dates and a reminder tray badge.
// Single window (singleton); tasks persist as one JSON record per task in
// the VFS under /Home/Library/Tasks (see store.js). Filter tabs (All /
// Active / Completed), inline rename, and a due-date menu round it out.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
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

export function create() {
  let mainWin = null;
  // Content root (the window's shadow root) — captured in setup, used for
  // all body queries since the window is isolated.
  let _bodyRoot = null;
  const els = {};
  let filter = "all"; // 'all' | 'active' | 'done'
  let editingId = null; // task id currently being inline-edited
  let rebuilding = false; // guards edit-input blur during a re-render
  let storeUnsub = null;

  function isVisible() {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains("minimized") && !mainWin.dataset.closed;
  }

  async function show() {
    await mountWindow({
      app: "tasks",
      singleton: true,
      title: "Tasks",
      label: "Tasks",
      minimized: true,
      width: 380,
      height: 480,
      minWidth: 300,
      minHeight: 260,
      isolated: true,
      // Tray-resident: × hides so reminders keep firing in the background
      // (issue #90).
      onClose: hide,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/tasks/template.html", "tpl-tasks"),
      setup: wireUp,
    });
    ensureTray({ onClick: () => toggleAppVisibility("tasks") });
    showWindowGroup(mainWin);
    await loadAll();
    render();
    // Focus the entry field so you can type a task immediately — but not on
    // mobile, where it would pop the on-screen keyboard over a fresh launch.
    if (!isMobile()) els.input?.focus();
  }

  function hide() {
    if (mainWin) hideWindowGroup(mainWin);
  }

  function onQuit() {
    try {
      storeUnsub?.();
    } catch {}
    storeUnsub = null;
  }

  function wireUp(win, root) {
    mainWin = win;
    _bodyRoot = root;
    els.input = root.querySelector(".tasks-input");
    els.addBtn = root.querySelector(".tasks-add-btn");
    els.tabs = root.querySelector(".tasks-filter");
    els.list = root.querySelector(".tasks-list");
    els.empty = root.querySelector(".tasks-empty");
    els.count = root.querySelector(".tasks-count");
    els.clear = root.querySelector(".tasks-clear");

    els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addFromInput();
      }
    });
    els.input.addEventListener("input", syncAddButton);
    els.addBtn.addEventListener("click", addFromInput);

    els.tabs.addEventListener("tab-change", (e) => {
      filter = e.detail.value;
      render();
    });

    els.list.addEventListener("click", onListClick);
    els.list.addEventListener("dblclick", onListDblClick);
    els.clear.addEventListener("click", () => {
      clearCompleted().catch((e) => console.error("[tasks] clear:", e));
    });

    storeUnsub = onChange(() => render());
    watchVfs();
    syncAddButton();
  }

  function syncAddButton() {
    els.addBtn.disabled = els.input.value.trim() === "";
  }

  function addFromInput() {
    const text = els.input.value.trim();
    if (!text) return;
    els.input.value = "";
    syncAddButton();
    // A new task is always active — if the user is looking at the
    // Completed filter, jump to All so the addition is visible.
    if (filter === "done") {
      filter = "all";
      els.tabs.value = "all";
    }
    createTask({ text }).catch((e) => console.error("[tasks] create:", e));
    els.input.focus();
  }

  // ── List interaction ────────────────────────────────────────────────

  function onListClick(e) {
    const row = e.target.closest(".task-row");
    if (!row) return;
    const id = row.dataset.id;
    if (e.target.closest(".task-toggle")) {
      const t = getTask(id);
      if (t) setDone(id, !t.done).catch((err) => console.error("[tasks] toggle:", err));
    } else if (e.target.closest(".task-due")) {
      openDueMenu(id, e.target.closest(".task-due"));
    } else if (e.target.closest(".task-delete")) {
      deleteTask(id).catch((err) => console.error("[tasks] delete:", err));
    }
  }

  function onListDblClick(e) {
    if (e.target.closest(".task-toggle, .task-due, .task-delete")) return;
    const row = e.target.closest(".task-row");
    if (!row) return;
    editingId = row.dataset.id;
    render();
  }

  function commitEdit(input) {
    if (editingId == null) return; // already handled (e.g. blur after re-render)
    const id = editingId;
    editingId = null;
    const val = input.value.trim();
    const cur = getTask(id);
    if (!val) {
      // emptied → delete the task
      deleteTask(id).catch((e) => console.error("[tasks] delete:", e));
      return;
    }
    if (cur && val !== cur.text) {
      updateTask(id, { text: val }).catch((e) => console.error("[tasks] rename:", e));
    } else {
      render(); // unchanged → just drop the input
    }
  }

  function cancelEdit() {
    if (editingId == null) return;
    editingId = null;
    render();
  }

  // ── Due dates ─────────────────────────────────────────────────────────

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

  // Native <input type="date"> inside a system dialog. The bespoke date
  // primitive is a known gap (see CLAUDE.md); Calendar's editor uses the
  // native control the same way, and it stays contained to this dialog.
  // customDialog renders the body OUTSIDE the window (a sibling in #content,
  // not inside the window's shadow root), so the app's adopted stylesheet
  // can't reach it — these few styles are set inline. Theme tokens still
  // resolve here since they're inherited :root custom properties.
  async function pickDate(id) {
    const t = getTask(id);
    const body = document.createElement("div");
    body.className = "tasks-datepick";
    body.style.cssText = "display:flex;justify-content:center;padding:4px 0;";
    const input = document.createElement("input");
    input.type = "date";
    input.className = "tasks-date-input";
    input.style.cssText =
      "background:var(--bg-input);color:rgb(var(--c-fg));" +
      "border:1px solid rgb(var(--c-accent) / 0.5);" +
      "font-family:'VT323', monospace;font-size:16px;padding:4px 8px;";
    input.value = t?.due || toDateStr(now());
    body.appendChild(input);
    setTimeout(() => input.focus(), 0);
    const ok = await customDialog({
      title: "Due Date",
      body,
      okLabel: "Set",
      parent: mainWin,
    });
    if (!ok) return;
    setDue(id, input.value || null);
  }

  // ── Rendering ─────────────────────────────────────────────────────────

  function matchesFilter(t) {
    if (filter === "active") return !t.done;
    if (filter === "done") return t.done;
    return true;
  }

  function compare(a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1; // active before done
    if (a.done) return (b.completedAt || 0) - (a.completedAt || 0); // recent first
    if (a.due && b.due) {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    } else if (a.due)
      return -1; // dated before undated
    else if (b.due) return 1;
    return (a.createdAt || 0) - (b.createdAt || 0); // oldest first
  }

  function render() {
    if (!mainWin || !els.list) return;
    const today = toDateStr(now());
    const all = getAllSync();
    const remaining = all.filter((t) => !t.done).length;
    const doneCount = all.length - remaining;
    const rows = all.filter(matchesFilter).sort(compare);

    rebuilding = true;
    const frag = document.createDocumentFragment();
    for (const t of rows) frag.appendChild(renderRow(t, today));
    els.list.replaceChildren(frag);
    rebuilding = false;

    if (rows.length === 0) {
      els.empty.textContent = emptyText(all.length);
      els.empty.hidden = false;
    } else {
      els.empty.hidden = true;
    }

    els.count.textContent =
      remaining === 0
        ? all.length === 0
          ? "No tasks"
          : "All done"
        : `${remaining} ${remaining === 1 ? "item" : "items"} left`;
    els.clear.hidden = doneCount === 0;

    if (editingId != null) {
      const inp = els.list.querySelector(".task-edit");
      if (inp) {
        inp.focus();
        const v = inp.value;
        inp.setSelectionRange(v.length, v.length);
      }
    }
  }

  function emptyText(total) {
    if (filter === "active")
      return total > 0 ? "Nothing to do — nice work." : "No tasks yet. Add one above.";
    if (filter === "done") return "No completed tasks yet.";
    return "No tasks yet. Add one above.";
  }

  function renderRow(t, today) {
    const li = document.createElement("li");
    li.className = "task-row";
    li.dataset.id = t.id;
    if (t.done) li.dataset.done = "";

    const toggle = document.createElement("button");
    toggle.className = "task-toggle";
    toggle.setAttribute("role", "checkbox");
    toggle.setAttribute("aria-checked", String(!!t.done));
    toggle.title = t.done ? "Mark as not done" : "Mark as done";
    toggle.innerHTML = `<span class="px-icon ${t.done ? "px-checkbox-on" : "px-checkbox"}"></span>`;
    li.appendChild(toggle);

    if (t.id === editingId) {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "task-edit";
      inp.value = t.text;
      inp.maxLength = 500;
      inp.setAttribute("aria-label", "Edit task");
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitEdit(inp);
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelEdit();
        }
      });
      inp.addEventListener("blur", () => {
        if (!rebuilding) commitEdit(inp);
      });
      li.appendChild(inp);
    } else {
      const text = document.createElement("span");
      text.className = "task-text";
      text.textContent = t.text;
      text.title = "Double-click to edit";
      li.appendChild(text);
    }

    const due = document.createElement("button");
    due.className = "task-due";
    if (t.due) {
      due.classList.add("has-due");
      const cls = dueClass(t.due, today);
      if (cls) due.classList.add(cls);
      due.textContent = formatDue(t.due, today);
      due.title = `Due ${t.due} — click to change`;
    } else {
      due.classList.add("is-empty");
      due.innerHTML = '<span class="px-icon px-clock"></span>';
      due.title = "Set due date";
    }
    li.appendChild(due);

    const del = document.createElement("button");
    del.className = "task-delete";
    del.title = "Delete task";
    del.setAttribute("aria-label", "Delete task");
    del.innerHTML = '<span class="px-icon px-trash"></span>';
    li.appendChild(del);

    return li;
  }

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // Store-backed, so they work headless (no window required); the open
  // window repaints itself via the store's change topic.

  async function add(args) {
    await loadAll();
    const task = await createTask({ text: args.title, due: args.due ?? null });
    return task.id;
  }

  async function complete({ id }) {
    await loadAll();
    if (!getTask(id)) {
      const err = new Error(`unknown task id "${id}"`);
      /** @type {any} */ (err).code = "BAD_ARGS";
      throw err;
    }
    await setDone(id, true);
  }

  async function pending() {
    await loadAll();
    return getAllSync()
      .filter((t) => !t.done)
      .map((t) => ({ id: t.id, title: t.text, due: t.due ?? null }));
  }

  return { show, hide, isVisible, onQuit, add, complete, pending };
}
