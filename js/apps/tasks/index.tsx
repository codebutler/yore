// Tasks — a to-do list with optional due dates and Active/All/Completed filter
// tabs. A single document-less Window over pc-os/storage (one JSON array under
// the app-namespaced "items" key). Add via the toolbar input (Enter / +), toggle
// a checkbox to complete, double-click a row to inline-rename, click the due chip
// for a quick-date menu, and Clear Completed in the statusbar.
//
// Matches v1 legacy/apps/tasks: same model + sort + relative due labels + tints.
// DEFERRED (backlog-gated): the reminder tray badge (pc-os/tray is an elevated
// chrome-only cap, not app-reachable); "Pick a Date…" arbitrary-date entry (the
// Input primitive has no type="date" and customDialog can't read an input value
// back — the quick menu covers Today/Tomorrow/Next Week/Clear); v1's one-JSON-
// file-per-task VFS layout (v2 uses a single pc-os/storage array — functionally
// identical, just not Filer-visible as individual files).
import { Window, Box, Text, Input, Button, Icon, Tabs, Tab, Statusbar } from "pc-ui";
import { createSignal } from "solid";
import type { StyleObject, ElementSpec, BoxHandle } from "pc-ui";
import { getJson, setJson } from "pc-os/storage";
import { now, timeout } from "pc-os/time";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import { toDateStr, addDays, formatDue, dueClass } from "./dates.ts";

interface Task {
  id: string;
  text: string;
  done: boolean;
  due: string | null;
  createdAt: number;
  completedAt: number | null;
}
type Filter = "all" | "active" | "done";

const STORE_KEY = "items";

const BODY_STYLE: StyleObject = { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", background: "var(--bg-window)", color: "rgb(var(--c-fg))" };
const TOOLBAR_STYLE: StyleObject = { display: "flex", gap: "6px", padding: "6px", flex: "0 0 auto" };
const INPUT_STYLE: StyleObject = { flex: "1 1 auto", height: "26px", border: "1px solid rgb(var(--c-accent) / 0.4)", fontSize: "16px" };
const ADD_STYLE: StyleObject = { height: "26px", minWidth: "30px" };
const LIST_WRAP_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", overflowY: "auto", position: "relative" };
const LIST_STYLE: StyleObject = { display: "flex", flexDirection: "column" };
const ROW_STYLE: StyleObject = { display: "flex", alignItems: "center", gap: "8px", padding: "5px 8px", borderBottom: "1px solid rgb(var(--c-accent) / 0.12)", "&:hover": { background: "rgb(var(--c-accent) / 0.06)" } };
const TOGGLE_STYLE: StyleObject = { flex: "0 0 auto", display: "inline-flex", alignItems: "center", justifyContent: "center", width: "22px", height: "22px", color: "rgb(var(--c-fg) / 0.7)", cursor: "var(--cursor-pointer)", "&:hover": { color: "rgb(var(--c-accent))" } };
const TEXT_STYLE: StyleObject = { flex: "1 1 auto", minWidth: "0", fontSize: "16px", lineHeight: "1.3", overflowWrap: "anywhere", cursor: "var(--cursor-text)" };
const TEXT_DONE_STYLE: StyleObject = { ...TEXT_STYLE, textDecoration: "line-through", color: "rgb(var(--c-fg) / 0.45)" };
const EDIT_STYLE: StyleObject = { flex: "1 1 auto", height: "24px", border: "1px solid rgb(var(--c-accent) / 0.6)", fontSize: "16px" };
const DUE_BASE: StyleObject = { flex: "0 0 auto", padding: "2px 6px", borderRadius: "3px", fontSize: "14px", cursor: "var(--cursor-pointer)" };
const DELETE_STYLE: StyleObject = { flex: "0 0 auto", display: "inline-flex", alignItems: "center", padding: "2px 4px", fontSize: "16px", color: "rgb(var(--c-fg) / 0.5)", opacity: 0.35, cursor: "var(--cursor-pointer)", "&:hover": { opacity: 1, color: "rgb(var(--c-warn))" } };
// v1's <cb-empty data-overlay>: absolute-centered over the list area (both axes),
// not an inline top block. LIST_WRAP_STYLE is position:relative (the anchor).
const EMPTY_STYLE: StyleObject = { position: "absolute", inset: "0", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 12px", textAlign: "center", fontStyle: "italic", color: "rgb(var(--c-fg) / 0.45)", pointerEvents: "none" };
const CLEAR_STYLE: StyleObject = { marginLeft: "auto", height: "20px", fontSize: "13px" };

// Per-due-state chip style (node-local — no descendant selectors, per v2 rule).
function dueStyle(due: string | null, today: string): StyleObject {
  if (!due) return { ...DUE_BASE, opacity: 0.35, fontSize: "16px", padding: "2px 4px", "&:hover": { opacity: 1, color: "rgb(var(--c-accent))" } };
  const cls = dueClass(due, today);
  if (cls === "is-overdue") return { ...DUE_BASE, background: "rgb(var(--c-warn) / 0.16)", color: "rgb(var(--c-warn))" };
  if (cls === "is-today") return { ...DUE_BASE, background: "rgb(var(--c-accent) / 0.18)", color: "rgb(var(--c-accent))" };
  return { ...DUE_BASE, background: "rgb(var(--c-accent) / 0.12)", color: "rgb(var(--c-fg) / 0.9)" };
}

export function App() {
  const [tasks, setTasks] = createSignal(loadTasks());
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [filter, setFilter] = createSignal("all" as Filter);
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [editingId, setEditingId] = createSignal(null as string | null);
  const [draft, setDraft] = createSignal("");
  const [inputKey, setInputKey] = createSignal(0); // bump to remount (clear) the add field
  let editText = "";
  let seq = 0;

  function loadTasks(): Task[] {
    const v = getJson<Task[]>(STORE_KEY);
    return Array.isArray(v) ? v : [];
  }
  function commit(next: Task[]): void {
    setTasks(next);
    setJson(STORE_KEY, next);
  }
  const mutate = (id: string, patch: Partial<Task>): void => commit(tasks().map((t) => (t.id === id ? { ...t, ...patch } : t)));

  function addFromInput(): void {
    const text = draft().trim();
    if (!text) return;
    setDraft("");
    setInputKey(inputKey() + 1); // remount the field empty + refocus
    if (filter() === "done") setFilter("all"); // a new task is active — make it visible
    commit([...tasks(), { id: `${now()}-${seq++}`, text, done: false, due: null, createdAt: now(), completedAt: null }]);
  }
  const toggleDone = (t: Task): void => mutate(t.id, { done: !t.done, completedAt: t.done ? null : now() });
  const deleteTask = (id: string): void => commit(tasks().filter((t) => t.id !== id));
  const clearCompleted = (): void => commit(tasks().filter((t) => !t.done));
  const setDue = (id: string, due: string | null): void => mutate(id, { due });

  function beginEdit(t: Task): void {
    editText = t.text;
    setEditingId(t.id);
  }
  function commitEdit(): void {
    const id = editingId();
    if (id == null) return; // already handled (e.g. blur after commit)
    setEditingId(null);
    const val = editText.trim();
    if (!val) { deleteTask(id); return; } // emptied → delete
    const cur = tasks().find((t) => t.id === id);
    if (cur && val !== cur.text) mutate(id, { text: val });
  }
  const cancelEdit = (): void => { setEditingId(null); };

  function openDueMenu(t: Task, e: MouseEvent): void {
    const today = new Date(now());
    const items: MenuEntry[] = [
      { label: "Today", onSelect: () => setDue(t.id, toDateStr(today)) },
      { label: "Tomorrow", onSelect: () => setDue(t.id, toDateStr(addDays(today, 1))) },
      { label: "Next Week", onSelect: () => setDue(t.id, toDateStr(addDays(today, 7))) },
    ];
    if (t.due) {
      items.push({ separator: true });
      items.push({ label: "Clear Due Date", onSelect: () => setDue(t.id, null) });
    }
    openMenu({ x: e.clientX, y: e.clientY, items });
  }

  function compare(a: Task, b: Task): number {
    if (a.done !== b.done) return a.done ? 1 : -1; // active before done
    if (a.done) return (b.completedAt ?? 0) - (a.completedAt ?? 0); // recent first
    if (a.due && b.due) { if (a.due !== b.due) return a.due < b.due ? -1 : 1; }
    else if (a.due) return -1; // dated before undated
    else if (b.due) return 1;
    return (a.createdAt ?? 0) - (b.createdAt ?? 0); // oldest first
  }
  const visible = (): Task[] => {
    const f = filter();
    return tasks().filter((t) => (f === "active" ? !t.done : f === "done" ? t.done : true)).sort(compare);
  };

  function renderRow(t: Task, today: string): ElementSpec {
    const editing = editingId() === t.id;
    return (
      <Box style={ROW_STYLE} data-task-row="" data-done={t.done ? "" : undefined} onDoubleClick={() => { if (!editing) beginEdit(t); }}>
        <Box role="checkbox" aria-checked={t.done ? "true" : "false"} data-task-toggle="" style={TOGGLE_STYLE} onClick={() => toggleDone(t)}>
          <Icon name={t.done ? "checkbox-on" : "checkbox"} style={{ width: "18px", height: "18px" }} />
        </Box>
        {editing
          ? <Input value={t.text} data-task-edit="" style={EDIT_STYLE}
              controllerRef={(h: BoxHandle) => { timeout(0, () => h.focus()); }}
              onInput={(v: string) => { editText = v; }}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === "Enter") { e.preventDefault(); commitEdit(); }
                else if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
              }}
              onBlur={() => commitEdit()} />
          : <Text style={t.done ? TEXT_DONE_STYLE : TEXT_STYLE} data-task-text="">{t.text}</Text>}
        <Box role="button" data-task-due="" aria-label="Set due date" style={dueStyle(t.due, today)} onClick={(e: MouseEvent) => openDueMenu(t, e)}>
          {t.due ? <Text>{formatDue(t.due, today)}</Text> : <Icon name="clock" style={{ width: "16px", height: "16px" }} />}
        </Box>
        <Box role="button" data-task-delete="" aria-label="Delete task" style={DELETE_STYLE} onClick={() => deleteTask(t.id)}>
          <Icon name="trash" style={{ width: "16px", height: "16px" }} />
        </Box>
      </Box>
    );
  }

  function emptyText(): string {
    if (filter() === "active") return tasks().length > 0 ? "Nothing to do — nice work." : "No tasks yet. Add one above.";
    if (filter() === "done") return "No completed tasks yet.";
    return "No tasks yet. Add one above.";
  }
  function countText(): string {
    const remaining = tasks().filter((t) => !t.done).length;
    if (remaining === 0) return tasks().length === 0 ? "No tasks" : "All done";
    return `${remaining} ${remaining === 1 ? "item" : "items"} left`;
  }

  return (
    <Window title="Tasks" width={380} height={480} minWidth={300} minHeight={260} bodyPadding={0}>
      <Box style={BODY_STYLE}>
        <Box style={TOOLBAR_STYLE}>
          {() => {
            inputKey(); // re-key: remount (clear + refocus) the field on add
            return (
              <Input type="text" placeholder="Add a task…" data-tasks-input="" style={INPUT_STYLE}
                controllerRef={(h: BoxHandle) => { timeout(0, () => h.focus()); }}
                onInput={(v: string) => setDraft(v)}
                onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); addFromInput(); } }} />
            );
          }}
          {() => (
            <Button variant="default" size="sm" data-tasks-add="" disabled={!draft().trim()} style={ADD_STYLE} onClick={() => addFromInput()}>
              <Icon name="plus" style={{ width: "16px", height: "16px" }} />
            </Button>
          )}
        </Box>
        {() => (
          <Tabs value={filter()} data-tasks-filter="" style={{ justifyContent: "center", borderBottom: "1px solid rgb(var(--c-accent) / 0.25)" }} onChange={(v: string) => { setFilter(v === "active" || v === "done" ? v : "all"); }}>
            <Tab value="all">All</Tab>
            <Tab value="active">Active</Tab>
            <Tab value="done">Completed</Tab>
          </Tabs>
        )}
        <Box style={LIST_WRAP_STYLE}>
          <Box style={LIST_STYLE} data-tasks-list="">
            {() => { const today = toDateStr(new Date(now())); return visible().map((t) => renderRow(t, today)); }}
          </Box>
          {() => (visible().length === 0 ? <Text style={EMPTY_STYLE} data-tasks-empty="">{emptyText()}</Text> : null)}
        </Box>
        <Statusbar selectable>
          <Text data-tasks-count="">{() => countText()}</Text>
          {() => (tasks().some((t) => t.done)
            ? <Button variant="default" size="sm" data-tasks-clear="" style={CLEAR_STYLE} onClick={() => clearCompleted()}>Clear Completed</Button>
            : null)}
        </Statusbar>
      </Box>
    </Window>
  );
}
