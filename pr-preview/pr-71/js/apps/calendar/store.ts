// Event store (ported from v1 apps/calendar/store.js). One JSON record per event
// under /Home/Library/Calendar (type "event", body = the canonical event JSON).
// The event's own `id` (the cross-process key for exdates/overrides/invites) is
// the cache key; the VFS PATH is the operational handle (v2 has no inode-keyed
// read/write in the pc-os/vfs surface, so this ports v1's inode keying to paths —
// watchVfs reloads on any mutation, so an external rename/move is observably
// equivalent). A small in-memory cache lets views render synchronously after a
// change. Change notifications go to local listeners (v1 used the global bus; the
// events-changed signal is calendar-internal, so a module-local Set suffices).
//
// Host-cap-backed (pc-os/vfs + pc-os/time) → not headless-importable; verified in
// the browser via the Calendar e2e, like v1's store.
import { list, read, write, mkdir, remove, stat, subscribe } from "pc-os/vfs";
import { now } from "pc-os/time";
import type { CalendarEvent } from "./recurrence.ts";

const ROOT = "/Home/Library/Calendar";
// Folder glyph for /Home/Library/Calendar in Filer (v1 appFolderIcon("px-calendar-2")).
const ROOT_ICON = { base: "px-folder", inside: "px-calendar-2" };

/** A change emitted to onChange listeners after a store mutation or a VFS reload. */
export interface EventChange {
  kind: "create" | "update" | "delete" | "reload";
  id?: string;
  event?: CalendarEvent;
}

const cache = new Map<string, { id: string; path: string; event: CalendarEvent }>();
let loaded = false;
let loading: Promise<CalendarEvent[]> | null = null;
const listeners = new Set<(c: EventChange) => void>();
let idCounter = 0;
let watchInstalled = false;

function notify(change: EventChange): void {
  for (const fn of listeners) {
    try { fn(change); } catch (e) { console.error("[calendar] change listener threw", e); }
  }
}

/** Subscribe to store changes; returns an unsubscribe. */
export function onChange(fn: (c: EventChange) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Mint a session-unique event id (pinned-clock prefix + a monotonic counter). */
export function newId(): string {
  return "evt-" + now().toString(36) + "-" + (idCounter++).toString(36);
}

function sanitizeName(s: unknown): string {
  return String(s ?? "event").replace(/[/\\:*?"<>|\n\r\t]+/g, " ").trim() || "event";
}

function recordFor(event: CalendarEvent): { type: string; creator: string; name: string; body: string } {
  // The record's display name is the title verbatim (v1 `event.title || "(untitled)"`);
  // the filesystem PATH is separately sanitized in createEvent (uniquePath/sanitizeName).
  const name = typeof event.title === "string" && event.title ? event.title : "(untitled)";
  return { type: "event", creator: "calendar", name, body: JSON.stringify(event) };
}

function eventFromBody(body: unknown): CalendarEvent | null {
  if (typeof body !== "string") return null;
  try {
    const ev: CalendarEvent = JSON.parse(body);
    return ev && typeof ev === "object" && typeof ev.id === "string" ? ev : null;
  } catch {
    return null;
  }
}

async function ensureRoot(): Promise<void> {
  try {
    await mkdir(ROOT, { icon: ROOT_ICON });
  } catch (err) {
    // Already-exists is the common case; any OTHER error must surface (v1 ensureRoot)
    // — swallowing all mkdir failures would mask a real VFS fault as "empty calendar".
    const code = err && typeof err === "object" && "code" in err ? err.code : null;
    if (code === "EEXIST" || code === "EISDIR") return;
    const existing = await stat(ROOT).catch(() => null);
    if (!existing) throw err;
  }
}

async function uniquePath(base: string): Promise<string> {
  if (!(await stat(base).catch(() => null))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!(await stat(candidate).catch(() => null))) return candidate;
  }
  return base;
}

/** Load every event from the VFS folder (once; cached). */
export async function loadAll(): Promise<CalendarEvent[]> {
  if (loaded) return getAllSync();
  if (loading) return loading;
  loading = (async () => {
    await ensureRoot();
    const items = await list(ROOT).catch(() => []);
    for (const entry of items) {
      if (entry.type === "folder") continue;
      try {
        const rec = await read(entry.path);
        const event = eventFromBody(rec?.body);
        if (event) cache.set(event.id, { id: event.id, path: entry.path, event });
      } catch {
        // Skip an unreadable entry — never let one bad record block the load.
      }
    }
    loaded = true;
    loading = null;
    return getAllSync();
  })();
  return loading;
}

/** The currently-cached events (synchronous; valid after loadAll). */
export function getAllSync(): CalendarEvent[] {
  return [...cache.values()].map((e) => e.event);
}

/** A single cached event by id, or null. */
export function getEvent(id: string): CalendarEvent | null {
  return cache.get(id)?.event ?? null;
}

/** Create an event (writes a new VFS record), returning the stored event. */
export async function createEvent(partial: Partial<CalendarEvent> & { dtStart: number; dtEnd: number }): Promise<CalendarEvent> {
  await ensureRoot();
  const id = typeof partial.id === "string" ? partial.id : newId();
  const createdAt = typeof partial.createdAt === "number" ? partial.createdAt : now();
  const event: CalendarEvent = { ...partial, id, createdAt };
  const path = await uniquePath(`${ROOT}/${sanitizeName(event.title)}`);
  await write(path, recordFor(event));
  cache.set(id, { id, path, event });
  notify({ kind: "create", id, event });
  return event;
}

/** Patch an existing event in place (same VFS path), returning the merged event. */
export async function updateEvent(id: string, partial: Partial<CalendarEvent>): Promise<CalendarEvent> {
  const slot = cache.get(id);
  if (!slot) throw new Error("Unknown event: " + id);
  const next: CalendarEvent = { ...slot.event, ...partial, id };
  await write(slot.path, recordFor(next));
  slot.event = next;
  notify({ kind: "update", id, event: next });
  return next;
}

/** Delete an event (removes its VFS record). */
export async function deleteEvent(id: string): Promise<void> {
  const slot = cache.get(id);
  if (!slot) return;
  await remove(slot.path);
  cache.delete(id);
  notify({ kind: "delete", id });
}

/** Watch the VFS folder so events created/removed elsewhere (Filer trash, import) reconcile. */
export function watchVfs(): void {
  if (watchInstalled) return;
  watchInstalled = true;
  subscribe(ROOT, async (evt: { path?: string } | undefined) => {
    if (evt?.path && !evt.path.startsWith(ROOT)) return;
    cache.clear();
    loaded = false;
    await loadAll();
    notify({ kind: "reload" });
  });
}
