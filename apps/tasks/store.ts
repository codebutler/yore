// Task store. One JSON-encoded record per task under /Home/Library/Tasks/,
// mirroring Calendar's event store: write() a typed record whose body is
// the canonical task JSON; list+readById to load; writeById to mutate. The
// VFS inode is the operational handle (survives renames); the task's own
// `id` is the cross-process identifier.
//
// A task:
//   { id, text, done, due, createdAt, completedAt }
//     due         — 'YYYY-MM-DD' date-only string, or null
//     completedAt — ms timestamp when marked done, or null
//
// The store keeps a small in-memory cache keyed by task id so the view can
// re-render synchronously after a change.

import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  readById,
  writeById,
  removeById,
  mkdir as vfsMkdir,
  appFolderIcon,
  subscribe as vfsSubscribe,
} from "../../sdk/system/files.ts";
import { emit as busEmit, on as busOn } from "../../sdk/system/bus.ts";

// The canonical task shape — the view imports this type.
export interface Task {
  id: string;
  text: string;
  done?: boolean;
  due?: string | null;
  createdAt?: number;
  completedAt?: number | null;
}

interface Slot {
  id: string;
  inodeId: string;
  task: Task;
}

const ROOT = "/Home/Library/Tasks";
const ROOT_ICON = appFolderIcon("px-list-box");
export const TOPIC_TASKS_CHANGED = "yore.tasks.changed";

// id → { id, inodeId, task }
const cache = new Map<string, Slot>();
let loaded = false;
let loading: Promise<Task[]> | null = null;

async function ensureRoot() {
  try {
    await vfsMkdir(ROOT, { icon: ROOT_ICON });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "EEXIST" || code === "EISDIR") return;
    const existing = await vfsStat(ROOT).catch(() => null);
    if (!existing) throw err;
  }
}

function recordFor(task: Task) {
  return {
    type: "task",
    creator: "tasks",
    name: fileName(task.text),
    body: JSON.stringify(task),
  };
}

function taskFromRecord(rec: { body?: string } | null | undefined): Task | null {
  try {
    return JSON.parse(rec?.body || "{}");
  } catch {
    return null;
  }
}

// Two tasks are content-equal iff their canonical JSON matches (fields are
// written in a stable order, so this is order-safe). Used to PRESERVE object
// identity across a VFS re-read: an unchanged task keeps its old reference so
// the view's keyed list (Solid mapArray) retains that row's live DOM instead of
// rebuilding it; only a genuinely-changed task gets a fresh reference (and thus
// a rebuilt row that reflects the change).
function sameTask(a: Task | null | undefined, b: Task | null | undefined): boolean {
  return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
}

// Reconcile the cache from the VFS folder in place, keyed by task id: reuse the
// existing task object when its content is unchanged, swap in the fresh one when
// it changed, add new ids, drop vanished ones. Replaces the old "clear + reload"
// so self-writes (which already updated the cache) no longer churn every task's
// identity and force a full row rebuild on every keystroke.
async function syncFromVfs() {
  await ensureRoot();
  const entries = await vfsList(ROOT).catch(() => []);
  const seen = new Set();
  for (const entry of entries) {
    if (entry.type === "folder" || entry.id == null) continue;
    try {
      const rec = await readById(entry.id);
      const fresh = taskFromRecord(rec);
      if (!fresh || !fresh.id) continue;
      seen.add(fresh.id);
      const prev = cache.get(fresh.id);
      const task = prev && sameTask(prev.task, fresh) ? prev.task : fresh;
      cache.set(fresh.id, { id: fresh.id, inodeId: entry.id, task });
    } catch {
      /* skip unreadable entries */
    }
  }
  for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
}

// Derive a tidy, filesystem-safe file name from the task text. Tasks can be
// long free text; keep the inode name short and stripped of path-hostile
// characters (the canonical text lives in the JSON body regardless).
function fileName(text: string): string {
  const clean = String(text || "Task")
    .replace(/[/\\:*?"<>|\n\r\t]+/g, " ")
    .trim();
  const short = clean.slice(0, 60).trim();
  return short || "Task";
}

async function uniquePath(base: string): Promise<string> {
  if (!(await vfsStat(base).catch(() => null))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!(await vfsStat(candidate).catch(() => null))) return candidate;
  }
  return base;
}

export function newId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "task-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
}

export async function loadAll(): Promise<Task[]> {
  if (loaded) return getAllSync();
  if (loading) return loading;
  loading = (async () => {
    await syncFromVfs();
    loaded = true;
    loading = null;
    return getAllSync();
  })();
  return loading;
}

export function getAllSync(): Task[] {
  return [...cache.values()].map((e) => e.task);
}

export function getTask(id: string): Task | null {
  return cache.get(id)?.task || null;
}

export async function createTask(partial: Partial<Task> & { text: string }): Promise<Task> {
  await ensureRoot();
  const id = partial.id || newId();
  const task: Task = {
    done: false,
    due: null,
    completedAt: null,
    ...partial,
    id,
    createdAt: partial.createdAt || Date.now(),
  };
  const path = await uniquePath(`${ROOT}/${fileName(task.text)}`);
  const entry = await vfsWrite(path, recordFor(task));
  cache.set(id, { id, inodeId: entry.id!, task }); // fresh write always yields an inode id
  busEmit(TOPIC_TASKS_CHANGED, { kind: "create", id, task });
  return task;
}

export async function updateTask(id: string, partial: Partial<Task>): Promise<Task> {
  const slot = cache.get(id);
  if (!slot) throw new Error("Unknown task: " + id);
  const next = { ...slot.task, ...partial, id };
  await writeById(slot.inodeId, recordFor(next));
  slot.task = next;
  busEmit(TOPIC_TASKS_CHANGED, { kind: "update", id, task: next });
  return next;
}

// Toggle done, stamping/clearing completedAt so the view can sort and the
// tray can ignore completed items.
export async function setDone(id: string, done: boolean): Promise<Task> {
  return updateTask(id, { done, completedAt: done ? Date.now() : null });
}

export async function deleteTask(id: string): Promise<void> {
  const slot = cache.get(id);
  if (!slot) return;
  try {
    await removeById(slot.inodeId);
  } catch (err) {
    console.error("[tasks] delete failed:", err);
    throw err;
  }
  cache.delete(id);
  busEmit(TOPIC_TASKS_CHANGED, { kind: "delete", id });
}

// Remove every completed task in one sweep. Emits a single change event
// after all the deletions so the view re-renders once.
export async function clearCompleted(): Promise<number> {
  const done = [...cache.values()].filter((e) => e.task.done);
  if (!done.length) return 0;
  for (const slot of done) {
    try {
      await removeById(slot.inodeId);
      cache.delete(slot.id);
    } catch (err) {
      console.error("[tasks] clearCompleted failed:", err);
    }
  }
  busEmit(TOPIC_TASKS_CHANGED, { kind: "clear-completed" });
  return done.length;
}

export function onChange(fn: () => void): () => void {
  return busOn(TOPIC_TASKS_CHANGED, fn);
}

// Watch the VFS folder so tasks created/deleted by other code paths (e.g.
// Filer trash) reflect in the cache.
let watchInstalled = false;
export function watchVfs() {
  if (watchInstalled) return;
  watchInstalled = true;
  vfsSubscribe(ROOT, async (evt: { path?: string } | null) => {
    if (!evt?.path?.startsWith(ROOT)) return;
    await syncFromVfs();
    busEmit(TOPIC_TASKS_CHANGED, { kind: "reload" });
  });
}
