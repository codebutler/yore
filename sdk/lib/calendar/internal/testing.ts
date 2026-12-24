// A calendar engine in memory, for tests: My Calendar and any calendars a
// test creates, events kept in a map, and the invitations, updates and
// cancellations it would send recorded instead of mailed. Free/busy answers
// nobody, publishing and sharing say they are unavailable. Not imported by
// app code.

import { clockText, ENGLISH } from "../../../system/time-format/internal/clock-text.ts";
import type { Answer } from "./free-busy.ts";
import type { CalendarCore, CoreFolder } from "./core.ts";
import type { CalendarEventRecord } from "./store.ts";
import { shouldAdvanceSequence, stampInvitationSequence } from "./invite-protocol.ts";

/** One letter the engine would have sent. */
export interface SentLetter {
  readonly kind: "invite" | "update" | "cancel" | "counter" | "rsvp" | "share";
  readonly eventId: string;
  readonly to: string[];
}

/** An in-memory engine and what it sent. */
export interface MemoryCalendar {
  readonly core: CalendarCore;
  /** The letters sent, oldest first. */
  sent(): readonly SentLetter[];
  /** Empty again: no events, no letters, only My Calendar. */
  reset(): void;
}

const UNAVAILABLE = "Not available in a test run.";

/** A memory engine whose clock is `now` and whose user is `me`; `text` writes its times. */
export function memoryCalendar(
  now: () => number,
  me: { pubkey: string; name: string },
  text = clockText(ENGLISH),
): MemoryCalendar {
  let events = new Map<string, CalendarEventRecord>();
  let folders: CoreFolder[] = [];
  let letters: SentLetter[] = [];
  let hidden: string[] = [];
  let counter = 0;
  let audience = "met";
  const listeners = new Set<(kind: string, id: string) => void>();
  const emit = (kind: string, id: string) => {
    for (const fn of listeners) fn(kind, id);
  };
  const mine = (): CoreFolder => ({
    v: 1,
    id: "mine",
    name: "My Calendar",
    color: "accent",
    path: "memory:calendar",
    syncing: false,
    share: null,
  });
  const reset = () => {
    events = new Map();
    folders = [mine()];
    letters = [];
    hidden = [];
    counter = 0;
  };
  reset();
  const decorate = (event: CalendarEventRecord): CalendarEventRecord => {
    const folder = folders.find((f) => f.id === (event.calendarId || "mine"));
    return {
      ...event,
      calendarId: folder?.id ?? "mine",
      ...(folder && folder.id !== "mine" ? { calendarColor: folder.color } : {}),
    };
  };
  const record = (kind: SentLetter["kind"], eventId: string, to: string[]) => {
    letters.push({ kind, eventId, to });
  };

  const core: CalendarCore = {
    now,
    text,
    me: () => Promise.resolve(me),
    events: () => [...events.values()].map(decorate),
    ownEvents: () =>
      [...events.values()].filter((e) => (e.calendarId || "mine") === "mine").map(decorate),
    event(id) {
      const event = events.get(id);
      return event ? decorate(event) : null;
    },
    folders: () => folders.map((f) => ({ ...f })),
    newId: () => `event-${String(++counter)}`,
    randomBytes: (n) => new Uint8Array(n).map((_, i) => (i * 37 + counter) & 0xff),
    create(data, calendarId) {
      const id = data.id || core.newId();
      const at = now();
      const event: CalendarEventRecord = {
        ...data,
        id,
        sequence: data.sequence ?? 0,
        createdAt: at,
        updatedAt: at,
        calendarId,
      };
      if (event.attendees)
        event.attendees = stampInvitationSequence([], event.attendees, event.sequence ?? 0);
      events.set(id, event);
      emit("create", id);
      return Promise.resolve(decorate(event));
    },
    update(id, patch) {
      const event = events.get(id);
      if (!event) return Promise.reject(new Error(`Unknown event: ${id}`));
      const next: CalendarEventRecord = { ...event, ...patch, id, updatedAt: now() };
      // The store's rules (store.ts updateEvent): an organizer's change the
      // invitees see advances the sequence, and each attendee keeps the
      // sequence they were invited at.
      if (
        patch.sequence === undefined &&
        event.attendees?.length &&
        shouldAdvanceSequence(event, next)
      )
        next.sequence = (event.sequence ?? 0) + 1;
      if (next.attendees)
        next.attendees = stampInvitationSequence(
          event.attendees,
          next.attendees,
          next.sequence ?? 0,
        );
      events.set(id, next);
      emit("update", id);
      return Promise.resolve(decorate(next));
    },
    remove(id) {
      events.delete(id);
      emit("delete", id);
      return Promise.resolve();
    },
    move(id, calendarId) {
      const event = events.get(id);
      if (event) events.set(id, { ...event, calendarId });
      emit("move", id);
      return Promise.resolve();
    },
    resolveConflict(id) {
      const event = events.get(id);
      if (event) {
        const { conflict: _conflict, ...rest } = event;
        events.set(id, rest);
      }
      emit("conflict-resolved", id);
      return Promise.resolve();
    },
    sendInvite(event, people) {
      record(
        "invite",
        event.id,
        people.map((p) => p.pubkey),
      );
      return Promise.resolve();
    },
    sendUpdate(event, excluded) {
      const skip = new Set(excluded);
      record(
        "update",
        event.id,
        (event.attendees ?? []).map((a) => a.pubkey).filter((key) => !skip.has(key)),
      );
      return Promise.resolve();
    },
    sendCancel(event) {
      if (event.attendees?.length && (!event.organizer || event.organizer === me.pubkey))
        record(
          "cancel",
          event.id,
          event.attendees.map((a) => a.pubkey),
        );
      return Promise.resolve();
    },
    sendCancelTo(event, removed) {
      record(
        "cancel",
        event.id,
        removed.map((a) => a.pubkey),
      );
      return Promise.resolve();
    },
    sendCounter(event) {
      record("counter", event.id, event.organizer ? [event.organizer] : []);
      return Promise.resolve();
    },
    async respond(event, status) {
      record("rsvp", event.id, event.organizer ? [event.organizer] : []);
      if (status === "declined") await core.remove(event.id);
      else
        await core.update(event.id, {
          attendees: (event.attendees ?? []).map((a) =>
            a.pubkey === me.pubkey ? { ...a, rsvp: "accepted" } : a,
          ),
        });
    },
    openRoom: () => Promise.resolve(),
    people: () => Promise.resolve([]),
    audience: () => audience,
    setAudience(value) {
      audience = value;
    },
    ask: (pubkeys) =>
      Promise.resolve(
        Object.fromEntries(
          pubkeys.map((key): [string, Answer] => [key, { status: "no-answer", busy: [] }]),
        ),
      ),
    cachedAnswer: () => null,
    hidden: () => [...hidden],
    setHidden(ids) {
      hidden = [...new Set(ids)];
      emit("calendar-update", "");
    },
    createCalendar(name, color) {
      const id = `calendar-${String(++counter)}`;
      folders.push({
        v: 1,
        id,
        name,
        color,
        path: `memory:calendar/${name}`,
        syncing: false,
        share: null,
      });
      emit("calendar-create", id);
      return Promise.resolve();
    },
    setCalendarInfo(id, patch) {
      folders = folders.map((f) => (f.id === id ? { ...f, ...patch } : f));
      emit("calendar-update", id);
      return Promise.resolve();
    },
    inviteLink: () => Promise.reject(new Error(UNAVAILABLE)),
    shareWith(id, pubkeys) {
      record("share", id, pubkeys);
      return Promise.resolve();
    },
    stopSharing: () => Promise.resolve(),
    leave(id) {
      folders = folders.filter((f) => f.id !== id);
      emit("calendar-update", id);
      return Promise.resolve();
    },
    publishState: () => ({ fileSharing: false, sharedFolders: 0, publicFolder: "/Public" }),
    published: () => null,
    publish: () => Promise.resolve(UNAVAILABLE),
    stopPublishing: () => Promise.resolve(),
    unsubscribe(id) {
      folders = folders.filter((f) => f.id !== id);
      emit("calendar-update", id);
      return Promise.resolve();
    },
    refresh: () => Promise.resolve(),
    offerLink: () => ({ name: "", problem: UNAVAILABLE }),
    joinLink: () => Promise.reject(new Error(UNAVAILABLE)),
    offerFile: () => Promise.resolve({ name: "", from: "", problem: UNAVAILABLE, already: false }),
    subscribe: () => Promise.reject(new Error(UNAVAILABLE)),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    release() {},
  };
  return { core, sent: () => letters, reset };
}
