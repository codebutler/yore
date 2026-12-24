// Event store. One JSON-encoded record per event under /Home/Library/calendar/.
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
  statById,
  write as vfsWrite,
  readText,
  writeText,
  writeById,
  removeById,
  move,
  uniqueName,
  mkdir as vfsMkdir,
  appFolderIcon,
  watch as vfsWatch,
} from "../../../system/files.ts";
import { rewordById } from "../../../system/files/internal/reword.ts";
import { emit as busEmit, on as busOn } from "../../../system/bus.ts";
import { syncedRootOf } from "../../../system/sync/internal/roots.ts";
import type { CalEvent } from "./event.ts";
import { shouldAdvanceSequence, stampInvitationSequence } from "./invite-protocol.ts";
import {
  calendarRoot,
  MINE,
  ownCalendarEvents,
  parseCalendarInfo,
  eventFromText,
  serializeEvent,
  fileNameFor,
  assertWritableCalendar,
  type CalendarInfo,
} from "./calendars.ts";
import { collapseById } from "./conflicts.ts";
import { rebaseEventChange } from "./event-merge.ts";
import { traceCalendar } from "./debug.ts";
import { createReloadQueue } from "./reload-queue.ts";
import { parseCalendar } from "./ics.ts";
import { safeSubscriptionFolderName } from "./publication-guards.ts";
import { canCommitSubscription } from "./subscription-refresh-guards.ts";
import { now } from "../../../std/time.ts";
import type { BuzzMeeting } from "./meeting.ts";
import { tellsPassword, withRoomOpened, withRoomSealed } from "./room-seal.ts";

const ROOT_ICON = appFolderIcon("px-calendar-2");
export const TOPIC_EVENTS_CHANGED = "yore.calendar.events.changed";

// An attendee/invitee on a stored event — the shape both invites.ts (send)
// and the RSVP listener (receive) read/write into `attendees`.
export interface Attendee {
  pubkey: string;
  name?: string;
  rsvp?: string;
  invitedSequence?: number;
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
  showTitleToBuddies?: boolean;
  sequence?: number;
  organizer?: string;
  organizerName?: string;
  attendees?: Attendee[];
  meeting?: BuzzMeeting | null;
  createdAt?: number;
  updatedAt?: number;
  /** Derived from the event file's folder; never written into the file. */
  calendarId?: string;
  calendarColor?: string;
  uid?: string;
  readOnly?: boolean;
  conflict?: { versions: Array<{ path: string; event: CalendarEventRecord }> };
}

interface CacheSlot {
  inodeId: string;
  path: string;
  calendarId: string;
  event: CalendarEventRecord;
}

export interface CalendarFolder extends CalendarInfo {
  path: string;
  pending?: boolean;
  publishedPath?: string;
  publishedShared?: boolean;
}

// Event ids can have several sync conflict copies. Only the selected version is shown.
const cache = new Map<string, CacheSlot[]>();
const calendars = new Map<string, CalendarFolder>();
let loaded = false;
let loading: Promise<CalendarEventRecord[]> | null = null;

async function ensureRoot(): Promise<void> {
  // mkdir emits a VFS change even when the folder exists. Avoid a reload loop
  // once the calendarRoot() watch is active.
  if (await vfsStat(calendarRoot()).catch(() => null)) return;
  try {
    await vfsMkdir(calendarRoot(), { icon: ROOT_ICON });
  } catch (err) {
    const code = (err as { code?: string } | undefined)?.code;
    if (code === "EEXIST" || code === "EISDIR") return;
    const existing = await vfsStat(calendarRoot()).catch(() => null);
    if (!existing) throw err;
  }
}

/** What the file at `path` is to say of `event`. Where nobody can say whether its
 *  calendar is shared, a password is sealed in My Calendar only. */
async function recordFor(event: CalendarEventRecord, path: string) {
  const isShared =
    !!event.meeting?.password &&
    (await syncedRootOf(path).then(
      (root) => root !== null,
      () => dirnameOf(path) !== calendarRoot(),
    ));
  return {
    type: "event",
    creator: "calendar",
    name: event.title || "(untitled)",
    body: serializeEvent(isShared ? { ...event } : await withRoomSealed(event)),
  };
}

const dirnameOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

async function uniquePath(base: string): Promise<string> {
  if (!(await vfsStat(base).catch(() => null))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${String(i)}`;
    if (!(await vfsStat(candidate).catch(() => null))) return candidate;
  }
  return base;
}

export function newId() {
  const runtime: { crypto?: { randomUUID?: () => string } } = globalThis;
  if (runtime.crypto?.randomUUID) return runtime.crypto.randomUUID();
  // Fallback for older runtimes — the desktop targets modern browsers
  // but this keeps things working in tests.
  return "evt-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
}

export async function loadAll(): Promise<CalendarEventRecord[]> {
  if (loaded) return getAllSync();
  if (loading) return loading;
  loading = (async () => {
    await ensureRoot();
    const next = new Map<string, CacheSlot[]>();
    const nextCalendars = new Map<string, CalendarFolder>();
    nextCalendars.set(MINE, {
      v: 1,
      id: MINE,
      name: "My Calendar",
      color: "accent",
      path: calendarRoot(),
    });
    const items = await vfsList(calendarRoot());
    const folders = items.filter((item) => item.type === "folder" && !!item.path);
    for (const folder of folders) {
      const folderPath = folder.path;
      if (!folderPath) continue;
      const entries = await vfsList(folderPath).catch(() => []);
      const infoEntries = entries.filter((entry) =>
        /^calendar(?: \(conflicted copy from .+\))?\.json$/.test(entry.name || ""),
      );
      const infos = (
        await Promise.all(
          infoEntries.map(async (entry) => {
            const info = parseCalendarInfo(await readText(entry.path || "").catch(() => ""));
            return info
              ? { info, path: entry.path || "", modifiedAt: Number(entry.modifiedAt) || 0 }
              : null;
          }),
        )
      ).filter((value) => value !== null);
      // A conflicted metadata file is still valid; take its newest version.
      infos.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
      const info = infos.at(0)?.info;
      const calendar: CalendarFolder = info
        ? { ...info, path: folderPath }
        : {
            v: 1,
            id: `pending:${folderPath}`,
            name: folder.name || folderPath.split("/").pop() || "Calendar",
            color: "share",
            path: folderPath,
            pending: true,
          };
      nextCalendars.set(calendar.id, calendar);
      if (calendar.subscription) {
        const saved = await readText(`${folderPath}/subscribed.ics`).catch(() => "");
        const parsed = parseCalendar(saved);
        for (const source of parsed?.events || []) {
          const id = `sub:${calendar.id}:${source.id}`;
          const event: CalendarEventRecord = {
            ...source,
            id,
            uid: source.id,
            calendarId: calendar.id,
            readOnly: true,
          };
          next.set(id, [
            { inodeId: "", path: `${folderPath}/subscribed.ics`, calendarId: calendar.id, event },
          ]);
        }
        continue;
      }
      for (const entry of entries) {
        if (
          entry.type === "folder" ||
          /^calendar(?: \(conflicted copy from .+\))?\.json$/.test(entry.name || "")
        )
          continue;
        await readEvent(entry, calendar.id);
      }
    }
    for (const entry of items) if (entry.type !== "folder") await readEvent(entry, MINE);
    async function readEvent(entry: (typeof items)[number], calendarId: string): Promise<void> {
      if (!entry.id) return;
      if (!entry.path) return;
      const parsed = eventFromText(await readText(entry.path).catch(() => ""));
      if (!parsed) return;
      const event = await withRoomOpened(parsed as unknown as CalendarEventRecord);
      const slots = next.get(event.id) || [];
      slots.push({ inodeId: entry.id, path: entry.path, calendarId, event });
      next.set(event.id, slots);
    }
    cache.clear();
    for (const [id, slots] of next) cache.set(id, slots);
    calendars.clear();
    for (const [id, info] of nextCalendars) calendars.set(id, info);
    loaded = true;
    traceCalendar("loaded", {
      folders: [...nextCalendars.values()].map((folder) => ({
        path: folder.path,
        pending: !!folder.pending,
      })),
      events: next.size,
      slots: [...next].map(([id, slots]) => ({ id, count: slots.length })),
      conflicts: [...next.values()].filter((slots) => slots.length > 1).length,
    });
    return getAllSync();
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** Reads the calendar's files again, for a decision that must not rest on
 *  what was read before: another program may have changed them since, and
 *  its change is heard a moment late. */
export async function reloadEvents(): Promise<void> {
  // One under way may have read past the change.
  await loading?.catch(() => {});
  loaded = false;
  await loadAll();
}

export function getAllSync(): CalendarEventRecord[] {
  return [...cache.keys()].map((id) => getEvent(id)).filter((event) => event !== null);
}

/** Events in My Calendar only, for publishing this desktop's free/busy time.
 * Shared folders contain every member's events and cannot establish who is busy. */
export function getOwnEventsSync(): CalendarEventRecord[] {
  return ownCalendarEvents(getAllSync());
}

export function getEvent(id: string): CalendarEventRecord | null {
  const result = collapseById(cache.get(id) || []);
  if (!result.shown) return null;
  return {
    ...result.shown.event,
    calendarId: result.shown.calendarId,
    calendarColor: calendars.get(result.shown.calendarId)?.color || "share",
    ...(result.conflict
      ? {
          conflict: {
            versions: result.conflict.versions.map((slot) => ({
              path: slot.path,
              event: slot.event,
            })),
          },
        }
      : {}),
  };
}

export function listCalendars(): CalendarFolder[] {
  return [...calendars.values()];
}

function assertCalendarWritable(id: string): void {
  const folder = calendars.get(id);
  if (!folder) throw new Error(`Unknown calendar: ${id}`);
  assertWritableCalendar(folder);
}

function folderFor(id: string): CalendarFolder {
  const folder = calendars.get(id);
  if (!folder || folder.pending) throw new Error(`Calendar is not ready: ${id}`);
  assertWritableCalendar(folder);
  return folder;
}

export async function createSubscription(
  source: string,
  host: string,
  text: string,
): Promise<CalendarFolder> {
  const parsed = parseCalendar(text);
  if (!parsed || !/^\/Neighbors\/[^/]+\/.+\.ics$/i.test(source) || source.split("/")[2] !== host)
    throw new Error("Invalid calendar subscription");
  await loadAll();
  const name = parsed.name || "Subscribed Calendar";
  const folderName = await uniqueName(calendarRoot(), safeSubscriptionFolderName(name));
  const path = `${calendarRoot()}/${folderName}`;
  await vfsMkdir(path);
  const info: CalendarFolder = {
    v: 1,
    id: newId(),
    name,
    color: parsed.color,
    path,
    subscription: { source, host, fetchedAt: now() },
  };
  await vfsWrite(`${path}/subscribed.ics`, {
    type: "txt",
    creator: "calendar",
    body: text,
    versioning: false,
  });
  await writeText(
    `${path}/calendar.json`,
    JSON.stringify({
      v: 1,
      id: info.id,
      name,
      color: parsed.color,
      subscription: info.subscription,
    }),
  );
  loaded = false;
  await loadAll();
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "subscription-create", id: info.id });
  return info;
}

export async function refreshSubscription(id: string): Promise<void> {
  const info = calendars.get(id);
  if (!info?.subscription) return;
  const { source, host } = info.subscription;
  let error: string | undefined;
  try {
    // A remote read may return an inline body cached before the publisher
    // removed the file. Listing the containing folder checks that it exists.
    const parent = source.slice(0, source.lastIndexOf("/"));
    const entries = await vfsList(parent);
    if (!entries.some((entry) => entry.path === source)) throw new Error("Published file missing");
    const text = await readText(source);
    if (!parseCalendar(text)) throw new Error("Unsupported calendar file");
    const path = `${info.path}/subscribed.ics`;
    if (text !== (await readText(path).catch(() => "")))
      await vfsWrite(path, { type: "txt", creator: "calendar", body: text, versioning: false });
  } catch (cause) {
    error = `Can't reach ${host}`;
    traceCalendar("subscription refresh failed", { source, cause: String(cause) });
  }
  if (
    !(await canCommitSubscription(
      info.path,
      () => calendars.get(id),
      async () => (await vfsStat(info.path).catch(() => null))?.type === "folder",
    ))
  )
    return;
  const subscription = { ...info.subscription, ...(error ? { error } : { fetchedAt: now() }) };
  if (!error) delete subscription.error;
  await writeText(
    `${info.path}/calendar.json`,
    JSON.stringify({ v: 1, id, name: info.name, color: info.color, subscription }),
  );
  calendars.set(id, { ...info, subscription });
  loaded = false;
  await loadAll();
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "subscription-refresh", id });
}

export async function createCalendar(name: string, color = "share"): Promise<CalendarFolder> {
  await loadAll();
  const clean = name.trim();
  if (!clean || /[/\\]/.test(clean) || clean === "." || clean === "..")
    throw new Error("Invalid calendar name");
  const folderName = await uniqueName(calendarRoot(), clean);
  const path = `${calendarRoot()}/${folderName}`;
  await vfsMkdir(path);
  const info: CalendarFolder = { v: 1, id: newId(), name: clean, color, path };
  await writeText(
    `${path}/calendar.json`,
    JSON.stringify({ v: 1, id: info.id, name: clean, color }),
  );
  calendars.set(info.id, info);
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "calendar-create", id: info.id });
  return info;
}

export async function setCalendarInfo(
  id: string,
  patch: Partial<Pick<CalendarInfo, "name" | "color">>,
): Promise<void> {
  const info = folderFor(id);
  const next = {
    v: 1 as const,
    id,
    name: patch.name ?? info.name,
    color: patch.color ?? info.color,
  };
  if (next.name === info.name && next.color === info.color) return;
  await writeText(`${info.path}/calendar.json`, JSON.stringify(next));
  calendars.set(id, { ...next, path: info.path });
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "calendar-update", id });
}

export async function createEvent(
  partial: Partial<CalendarEventRecord> & Pick<CalendarEventRecord, "dtStart" | "dtEnd">,
  options: { calendarId?: string } = {},
): Promise<CalendarEventRecord | null> {
  await loadAll();
  const id = partial.id || newId();
  const calendarId = options.calendarId || MINE;
  const folder = folderFor(calendarId);
  const event: CalendarEventRecord = {
    ...partial,
    id,
    sequence: partial.sequence ?? 0,
    createdAt: partial.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  if (event.attendees)
    event.attendees = stampInvitationSequence([], event.attendees, event.sequence ?? 0);
  const name = fileNameFor(event.title, id, calendarId !== MINE);
  const path = await uniquePath(`${folder.path}/${name}`);
  const entry = await vfsWrite(path, await recordFor(event, path));
  const inodeId = entry.id;
  if (inodeId === undefined) throw new Error("Calendar write returned no inode id");
  cache.set(id, [{ inodeId, path, calendarId, event }]);
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "create", id });
  return getEvent(id);
}

/** Lays `partial`, made for the event as `slot` has it, over its file as it is
 *  now, and writes that; null when it changes nothing. The write is refused
 *  when another program was there in between, and is then made anew. */
async function writeChange(
  slot: CacheSlot,
  partial: Partial<CalendarEventRecord>,
): Promise<{ slot: CacheSlot; next: CalendarEventRecord | null }> {
  const { id } = slot.event;
  const read = slot.event;
  for (let attempt = 1; ; attempt++) {
    const file = await statById(slot.inodeId).catch(() => null);
    const stored = file?.path ? eventFromText(await readText(file.path).catch(() => "")) : null;
    if (!file || stored?.id !== id) {
      // Another program's save may have put a new file in its place. An event
      // that is gone is not written back.
      await reloadEvents();
      const found = collapseById(cache.get(id) || []).shown;
      if (!found || attempt === 5)
        throw new Error("Another program removed or replaced this event");
      slot = found;
      continue;
    }
    const current = await withRoomOpened(stored as unknown as CalendarEventRecord);
    const change = rebaseEventChange(read, partial, current);
    if (change.sequence !== undefined && change.sequence < (current.sequence ?? 0)) {
      await reloadEvents();
      throw new Error("The calendar already has a newer version of this event");
    }
    const next: CalendarEventRecord = { ...current, ...change, id };
    // Only organizer-owned, attendee-visible changes advance the wire revision.
    // Incoming updates supply their own sequence; RSVP/private notes do not.
    if (
      partial.sequence === undefined &&
      current.attendees?.length &&
      shouldAdvanceSequence(current, next)
    )
      next.sequence = (current.sequence ?? 0) + 1;
    if (next.attendees)
      next.attendees = stampInvitationSequence(
        current.attendees,
        next.attendees,
        next.sequence ?? 0,
      );
    // A form opened and saved unchanged must not generate a new sync revision.
    if (serializeEvent({ ...next, updatedAt: current.updatedAt }) === serializeEvent(current)) {
      slot.event = current;
      return { slot, next: null };
    }
    next.updatedAt = Date.now();
    try {
      await writeById(slot.inodeId, await recordFor(next, file.path ?? slot.path), {
        base: {
          modifiedAt: Number(file.modifiedAt),
          size: file.size,
          generation: file.generation,
        },
      });
      return { slot, next };
    } catch (error) {
      const { code } = error as { code?: string };
      if ((code !== "ECHANGED" && code !== "ENOENT") || attempt === 5) throw error;
    }
  }
}

export async function updateEvent(
  id: string,
  partial: Partial<CalendarEventRecord>,
): Promise<CalendarEventRecord | null> {
  const known = collapseById(cache.get(id) || []).shown;
  if (!known) throw new Error("Unknown event: " + id);
  assertCalendarWritable(known.calendarId);
  const { slot, next } = await writeChange(known, partial);
  // A reload while it was written may have made new slots.
  for (const each of new Set([slot, ...(cache.get(id) ?? [])]))
    if (each.inodeId === slot.inodeId) each.event = next ?? each.event;
  if (!next) return getEvent(id);
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "update", id });
  return getEvent(id);
}

/** Puts the room passwords in the events' files as they are to be there
 *  (room-seal.ts): sealed, or said outright in a calendar that others have too.
 *  Older files say them outright, and a calendar may be shared, or no more, since
 *  they were written. A file that changes meanwhile is left for the next time, and
 *  so is every one while nobody can say what is shared. No version is kept of what
 *  is replaced, which would say the password; those there are stay. */
export async function settleRooms(): Promise<void> {
  for (const slot of [...cache.values()].flat()) {
    if (!slot.inodeId || !slot.event.meeting) continue;
    try {
      const file = await statById(slot.inodeId);
      const stored = file?.path ? eventFromText(await readText(file.path)) : null;
      if (!file?.path || !stored || stored.id !== slot.event.id) continue;
      const root = await syncedRootOf(file.path);
      const isPlain = tellsPassword(stored as unknown as CalendarEventRecord);
      if (isPlain === (root !== null) || root?.readOnly) continue;
      const event = await withRoomOpened(stored as unknown as CalendarEventRecord);
      // (Somebody else's seal is theirs to open.)
      if (!event.meeting?.password) continue;
      await rewordById(slot.inodeId, await recordFor(event, file.path), {
        modifiedAt: Number(file.modifiedAt),
        size: file.size,
        generation: file.generation,
      });
    } catch (error) {
      traceCalendar("room not settled", slot.path, String(error));
    }
  }
}

export async function deleteEvent(id: string): Promise<void> {
  const slots = cache.get(id) || [];
  if (!slots.length) return;
  for (const slot of slots) assertCalendarWritable(slot.calendarId);
  try {
    for (const slot of slots) await removeById(slot.inodeId);
  } catch (err) {
    console.error("[calendar] delete failed:", err);
    throw err;
  }
  cache.delete(id);
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "delete", id });
}

export async function moveEventToCalendar(id: string, calendarId: string): Promise<void> {
  const slots = cache.get(id) || [];
  if (slots.length > 1) throw new Error("Choose a conflict version before moving this event");
  const slot = collapseById(slots).shown;
  if (!slot) throw new Error(`Unknown event: ${id}`);
  assertCalendarWritable(slot.calendarId);
  if (slot.calendarId === calendarId) return;
  const folder = folderFor(calendarId);
  const name = fileNameFor(slot.event.title, id, calendarId !== MINE);
  const path = await uniquePath(`${folder.path}/${name}`);
  await move(slot.path, path);
  slot.path = path;
  slot.calendarId = calendarId;
  if (slot.event.meeting) await settleRooms();
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "move", id });
}

export async function resolveConflict(id: string, keepPath: string): Promise<void> {
  const slots = cache.get(id) || [];
  if (!slots.some((slot) => slot.path === keepPath)) throw new Error("Unknown conflict version");
  for (const slot of slots) assertCalendarWritable(slot.calendarId);
  for (const slot of slots) if (slot.path !== keepPath) await removeById(slot.inodeId);
  cache.set(
    id,
    slots.filter((slot) => slot.path === keepPath),
  );
  busEmit(TOPIC_EVENTS_CHANGED, { kind: "conflict-resolved", id });
}

export function onChange(fn: { (): void; (): void }) {
  return busOn(TOPIC_EVENTS_CHANGED, fn);
}

// Watch the VFS folder so events created/deleted by other code paths
// (e.g. Filer trash, future .ics import) reflect in the cache.
let watchInstalled = false;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
const reloadQueue = createReloadQueue(
  async () => {
    const hadInflightLoad = loading !== null;
    loaded = false;
    traceCalendar("reload", { hadInflightLoad });
    await loadAll();
    // loadAll returns the existing promise if a watcher fires mid-load.
    // That snapshot may predate the mutation, so take a fresh one.
    if (hadInflightLoad) {
      loaded = false;
      await loadAll();
    }
  },
  () => {
    busEmit(TOPIC_EVENTS_CHANGED, { kind: "reload" });
  },
);
export function watchVfs() {
  if (watchInstalled) return;
  watchInstalled = true;
  vfsWatch(calendarRoot(), (evt) => {
    // Reload on any mutation under calendarRoot(). Cheap — the folder
    // typically holds tens of files, not thousands. If the event count
    // ever spikes, swap this for a per-id reconciliation.
    if (!evt.path.startsWith(calendarRoot())) return;
    reloadQueue.request();
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      void reloadQueue.flush().catch((error: unknown) => {
        console.error("[calendar] reload failed:", error);
      });
    }, 250);
  });
}
