// Event store. One JSON-encoded record per event under /Home/Library/Calendar/.
// Pattern mirrors Mail's envelope store: write() a typed record whose
// body is the canonical event JSON; list+readById to load; writeById
// to mutate. The VFS inode is the operational handle (survives renames
// if we ever rename event files); the event's own `id` is a uuid and
// is the cross-process identifier (used by invites, exdate overrides,
// instance keys, etc.).
//
// The store keeps a small in-memory cache keyed by event id so views
// can re-render synchronously after a vfs.subscribe change event.

import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  readById,
  writeById,
  removeById,
  mkdir as vfsMkdir,
  appFolderIcon,
  watch as vfsWatch,
} from "../../sdk/system/files.ts";
import { emit as busEmit, on as busOn } from "../../sdk/system/bus.ts";
import type { CalEvent } from "./views/common.ts";

const ROOT = "/Home/Library/Calendar";
const ROOT_ICON = appFolderIcon("px-calendar-2");
export const TOPIC_EVENTS_CHANGED = "yore.calendar.events.changed";

// An attendee/invitee on a stored event — the shape both invites.ts (send)
// and the RSVP listener (receive) read/write into `attendees`.
export interface Attendee {
  pubkey: string;
  name?: string;
  rsvp?: string;
}

// A persisted calendar event. CalEvent (views/common.ts) is the loose
// event-instance shape shared with the recurrence/view modules (id/dtStart/
// dtEnd/etc, with an index signature for everything else since "the
// underlying store is plain untyped JS" per its own doc comment) — this is
// the store's own fuller view of that same JSON record: a real `id` is
// always assigned at creation, plus the invite-related fields (notes,
// organizer identity, attendee list, createdAt) invites.ts and the editor
// read/write, narrowed out of CalEvent's generic index signature.
export interface CalendarEventRecord extends CalEvent {
  id: string;
  notes?: string;
  privateNote?: string;
  sequence?: number;
  organizer?: string;
  organizerName?: string;
  attendees?: Attendee[];
  createdAt?: number;
}

interface CacheSlot {
  id: string;
  inodeId: string;
  event: CalendarEventRecord;
}

// id → { id, inodeId, event }
const cache = new Map<string, CacheSlot>();
let loaded = false;
let loading: Promise<CalendarEventRecord[]> | null = null;

async function ensureRoot(): Promise<void> {
  try {
    await vfsMkdir(ROOT, { icon: ROOT_ICON });
  } catch (err) {
    const code = (err as { code?: string } | undefined)?.code;
    if (code === "EEXIST" || code === "EISDIR") return;
    const existing = await vfsStat(ROOT).catch(() => null);
    if (!existing) throw err;
  }
}

function recordFor(event: CalendarEventRecord) {
  return {
    type: "event",
    creator: "calendar",
    name: event.title || "(untitled)",
    body: JSON.stringify(event),
  };
}

function eventFromRecord(rec: { body?: string } | null | undefined): CalendarEventRecord | null {
  try {
    return JSON.parse(rec?.body || "{}");
  } catch {
    return null;
  }
}

function sanitizeName(s: unknown): string {
  return (
    String(s || "event")
      .replace(/[/\\:*?"<>|\n\r\t]+/g, " ")
      .trim() || "event"
  );
}

async function uniquePath(base: string): Promise<string> {
  if (!(await vfsStat(base).catch(() => null))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!(await vfsStat(candidate).catch(() => null))) return candidate;
  }
  return base;
}

export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  // Fallback for older runtimes — the desktop targets modern browsers
  // but this keeps things working in tests.
  return "evt-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
}

export async function loadAll(): Promise<CalendarEventRecord[]> {
  if (loaded) return [...cache.values()].map((e) => e.event);
  if (loading) return loading;
  loading = (async () => {
    await ensureRoot();
    const items = await vfsList(ROOT).catch(() => []);
    for (const entry of items) {
      if (entry.type === "folder" || entry.id == null) continue;
      try {
        const rec = await readById(entry.id);
        const event = eventFromRecord(rec);
        if (!event || !event.id) continue;
        cache.set(event.id, { id: event.id, inodeId: entry.id, event });
      } catch {
        /* skip unreadable entries */
      }
    }
    loaded = true;
    loading = null;
    return [...cache.values()].map((e) => e.event);
  })();
  return loading;
}

export function getAllSync(): CalendarEventRecord[] {
  return [...cache.values()].map((e) => e.event);
}

export function getEvent(id: string): CalendarEventRecord | null {
  return cache.get(id)?.event || null;
}

export async function createEvent(
  partial: Partial<CalendarEventRecord> & Pick<CalendarEventRecord, "dtStart" | "dtEnd">,
): Promise<CalendarEventRecord> {
  await ensureRoot();
  const id = partial.id || newId();
  const event: CalendarEventRecord = {
    ...partial,
    id,
    sequence: partial.sequence ?? 0,
    createdAt: partial.createdAt || Date.now(),
  };
  const name = sanitizeName(event.title);
  const path = await uniquePath(`${ROOT}/${name}`);
  const entry = await vfsWrite(path, recordFor(event));
  cache.set(id, { id, inodeId: entry.id!, event }); // fresh write always yields an inode id
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "create", id, event });
  return event;
}

export async function updateEvent(
  id: string,
  partial: Partial<CalendarEventRecord>,
): Promise<CalendarEventRecord> {
  const slot = cache.get(id);
  if (!slot) throw new Error("Unknown event: " + id);
  const next: CalendarEventRecord = { ...slot.event, ...partial, id };
  // Only organizer-owned, attendee-visible changes advance the wire revision.
  // Incoming updates supply their own sequence; RSVP/private notes do not.
  if (
    (partial.sequence === undefined &&
      slot.event.attendees?.length &&
      [
        "title",
        "location",
        "dtStart",
        "dtEnd",
        "allDay",
        "recur",
        "exdates",
        "overrides",
        "notes",
        "category",
      ].some((key) => JSON.stringify(slot.event[key]) !== JSON.stringify(next[key]))) ||
    (partial.sequence === undefined &&
      !!slot.event.attendees?.length &&
      JSON.stringify((slot.event.attendees || []).map((a) => a.pubkey).sort()) !==
        JSON.stringify((next.attendees || []).map((a) => a.pubkey).sort()))
  ) {
    next.sequence = (slot.event.sequence ?? 0) + 1;
  }
  await writeById(slot.inodeId, recordFor(next));
  slot.event = next;
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "update", id, event: next });
  return next;
}

export async function deleteEvent(id: string): Promise<void> {
  const slot = cache.get(id);
  if (!slot) return;
  try {
    await removeById(slot.inodeId);
  } catch (err) {
    console.error("[calendar] delete failed:", err);
    throw err;
  }
  cache.delete(id);
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "delete", id });
}

export function onChange(fn: { (): void; (): void }) {
  return busOn(TOPIC_EVENTS_CHANGED, fn);
}

// Watch the VFS folder so events created/deleted by other code paths
// (e.g. Filer trash, future .ics import) reflect in the cache.
let watchInstalled = false;
export function watchVfs() {
  if (watchInstalled) return;
  watchInstalled = true;
  vfsWatch(ROOT, async (evt: { path: string }) => {
    // Reload on any mutation under /Home/Library/Calendar. Cheap — the folder
    // typically holds tens of files, not thousands. If the event count
    // ever spikes, swap this for a per-id reconciliation.
    if (!evt?.path?.startsWith(ROOT)) return;
    cache.clear();
    loaded = false;
    await loadAll();
    busEmit(TOPIC_EVENTS_CHANGED, { kind: "reload" });
  });
}
