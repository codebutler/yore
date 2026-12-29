// Pure YorePost calendar wire protocol. Keep this module headless: Mail, VFS,
// identity, and UI are deliberately outside the protocol boundary.
import { parseMeeting, type BuzzMeeting } from "./meeting.ts";
export const INVITE_KIND = "calendar-invite";
export const UPDATE_KIND = "calendar-update";
export const CANCEL_KIND = "calendar-cancel";
export const COUNTER_KIND = "calendar-counter";
export const RSVP_KIND = "calendar-rsvp";

export interface EventPayload {
  eventId: string;
  sequence: number;
  title?: string;
  location?: string;
  notes?: string;
  category?: string;
  allDay?: boolean;
  dtStart: number;
  dtEnd: number;
  recur?: unknown;
  exdates?: number[];
  overrides?: Record<string, unknown>;
  meeting?: BuzzMeeting | null;
  organizer?: { pubkey: string; name?: string };
  change?: "time" | "location" | "title" | "recurrence" | "details";
}
export interface CancelPayload {
  eventId: string;
  sequence: number;
}
export interface CounterPayload extends CancelPayload {
  dtStart: number;
  dtEnd: number;
  proposer: { pubkey: string; name?: string };
}
export interface RsvpPayload {
  eventId: string;
  sequence: number;
  status: "accepted" | "declined";
  respondent: { pubkey: string; name?: string };
}
export type CalendarMessage =
  | { kind: typeof INVITE_KIND | typeof UPDATE_KIND; payload: EventPayload }
  | { kind: typeof CANCEL_KIND; payload: CancelPayload }
  | { kind: typeof COUNTER_KIND; payload: CounterPayload }
  | { kind: typeof RSVP_KIND; payload: RsvpPayload };

interface EventSource {
  id: string;
  sequence?: number;
  title?: string;
  location?: string;
  notes?: string;
  category?: string;
  allDay?: boolean;
  dtStart: number;
  dtEnd: number;
  recur?: unknown;
  exdates?: number[];
  overrides?: Record<string, unknown>;
  meeting?: BuzzMeeting | null;
  organizer?: string;
  organizerName?: string;
  attendees?: { pubkey: string }[];
}
const sharedKeys = [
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
  "meeting",
] as const;
export function sharedContentChanged(previous: EventSource, next: EventSource): boolean {
  return sharedKeys.some((key) => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
}
export function shouldAdvanceSequence(previous: EventSource, next: EventSource): boolean {
  const current = new Set((next.attendees || []).map((a) => a.pubkey));
  return (
    sharedContentChanged(previous, next) ||
    (previous.attendees || []).some((a) => !current.has(a.pubkey))
  );
}
export function stampInvitationSequence<T extends { pubkey: string; invitedSequence?: number }>(
  previous: readonly T[] | undefined,
  next: readonly T[],
  sequence: number,
): T[] {
  const old = new Map((previous || []).map((attendee) => [attendee.pubkey, attendee]));
  return next.map((attendee) => {
    const prior = old.get(attendee.pubkey);
    return { ...attendee, invitedSequence: prior ? (prior.invitedSequence ?? 0) : sequence };
  });
}
export function buildEventPayload(event: EventSource): EventPayload {
  return {
    eventId: event.id,
    sequence: event.sequence ?? 0,
    title: event.title || "",
    location: event.location || "",
    notes: event.notes || "",
    category: event.category || "other",
    allDay: !!event.allDay,
    dtStart: event.dtStart,
    dtEnd: event.dtEnd,
    recur: event.recur || null,
    exdates: event.exdates || [],
    overrides: event.overrides || {},
    meeting: parseMeeting(event.meeting),
    organizer: { pubkey: event.organizer || "", name: event.organizerName || "" },
  };
}
export function compareSequence(incoming: number, local: number | undefined): -1 | 0 | 1 {
  return incoming < (local ?? 0) ? -1 : incoming > (local ?? 0) ? 1 : 0;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const sequence = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const identity = (v: unknown): v is { pubkey: string; name?: string } =>
  object(v) && text(v.pubkey) && (v.name === undefined || typeof v.name === "string");
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
export interface RecurRule {
  // Legacy recurrence admission compares String(freq), preserving custom
  // coercible input while the remaining validated fields have concrete types.
  freq: unknown;
  interval?: number;
  count?: number;
  until?: number;
  bymonthday?: number;
  byday?: string[];
}
export function isRecurRule(v: unknown): v is RecurRule | null | undefined {
  if (v == null) return true;
  if (!object(v) || !["WEEKLY", "MONTHLY", "YEARLY"].includes(String(v.freq))) return false;
  if (v.interval !== undefined && !positive(v.interval)) return false;
  if (v.count !== undefined && !positive(v.count)) return false;
  if (v.until !== undefined && !time(v.until)) return false;
  if (v.bymonthday !== undefined && (!positive(v.bymonthday) || v.bymonthday > 31)) return false;
  if (
    v.byday !== undefined &&
    (!Array.isArray(v.byday) ||
      !v.byday.every(
        (day: unknown) =>
          typeof day === "string" && ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].includes(day),
      ))
  )
    return false;
  return Object.keys(v).every((key) =>
    ["freq", "interval", "count", "until", "bymonthday", "byday"].includes(key),
  );
}
const recurrence = isRecurRule;
// Legacy invitation discriminants were compared after String normalization.
function discriminatorText(value: unknown): string {
  return String(value);
}
function overrides(v: unknown): boolean {
  if (!object(v)) return false;
  return Object.entries(v).every(
    ([stamp, patch]) =>
      sequence(Number(stamp)) &&
      object(patch) &&
      Object.entries(patch).every(([key, value]) => {
        if (["title", "location", "notes", "category"].includes(key))
          return typeof value === "string";
        if (key === "allDay") return typeof value === "boolean";
        if (["dtStart", "dtEnd"].includes(key)) return time(value);
        return false;
      }),
  );
}

export function describeEventChange(
  previous: EventSource,
  next: EventSource,
): EventPayload["change"] {
  if (previous.dtStart !== next.dtStart || previous.dtEnd !== next.dtEnd) return "time";
  if (previous.location !== next.location) return "location";
  if (previous.title !== next.title) return "title";
  if (
    JSON.stringify(previous.recur) !== JSON.stringify(next.recur) ||
    JSON.stringify(previous.exdates) !== JSON.stringify(next.exdates) ||
    JSON.stringify(previous.overrides) !== JSON.stringify(next.overrides)
  )
    return "recurrence";
  return "details";
}

export function parseCalendarMessage(kind: string, raw: unknown): CalendarMessage | null {
  if (!object(raw) || !text(raw.eventId)) return null;
  if (kind === INVITE_KIND || kind === UPDATE_KIND) {
    // Old invitations predate sequences; they are revision zero.
    if (kind === UPDATE_KIND && !sequence(raw.sequence)) return null;
    if (raw.sequence !== undefined && !sequence(raw.sequence)) return null;
    if (!time(raw.dtStart) || !time(raw.dtEnd) || raw.dtEnd <= raw.dtStart) return null;
    if (raw.organizer !== undefined && !identity(raw.organizer)) return null;
    if (raw.exdates !== undefined && (!Array.isArray(raw.exdates) || !raw.exdates.every(time)))
      return null;
    if (raw.overrides !== undefined && !overrides(raw.overrides)) return null;
    if (raw.recur !== undefined && !recurrence(raw.recur)) return null;
    if (raw.meeting !== undefined && raw.meeting !== null && !parseMeeting(raw.meeting))
      return null;
    if (
      raw.change !== undefined &&
      !["time", "location", "title", "recurrence", "details"].includes(
        discriminatorText(raw.change),
      )
    )
      return null;
    for (const key of ["title", "location", "notes", "category"] as const) {
      if (raw[key] !== undefined && typeof raw[key] !== "string") return null;
    }
    if (raw.allDay !== undefined && typeof raw.allDay !== "boolean") return null;
    return {
      kind,
      payload: {
        eventId: raw.eventId,
        sequence: raw.sequence ?? 0,
        title: raw.title as string | undefined,
        location: raw.location as string | undefined,
        notes: raw.notes as string | undefined,
        category: raw.category as string | undefined,
        allDay: raw.allDay,
        dtStart: raw.dtStart,
        dtEnd: raw.dtEnd,
        recur: raw.recur,
        exdates: raw.exdates,
        overrides: raw.overrides as Record<string, unknown> | undefined,
        meeting: raw.meeting ? parseMeeting(raw.meeting) : null,
        organizer: raw.organizer
          ? {
              pubkey: (raw.organizer as { pubkey: string }).pubkey,
              name: (raw.organizer as { name?: string }).name,
            }
          : undefined,
        change: raw.change as EventPayload["change"],
      } as EventPayload,
    };
  }
  if (kind === CANCEL_KIND && sequence(raw.sequence))
    return { kind, payload: { eventId: raw.eventId, sequence: raw.sequence } };
  if (
    kind === COUNTER_KIND &&
    sequence(raw.sequence) &&
    time(raw.dtStart) &&
    time(raw.dtEnd) &&
    raw.dtEnd > raw.dtStart &&
    identity(raw.proposer)
  )
    return {
      kind,
      payload: {
        eventId: raw.eventId,
        sequence: raw.sequence,
        dtStart: raw.dtStart,
        dtEnd: raw.dtEnd,
        proposer: {
          pubkey: (raw.proposer as { pubkey: string }).pubkey,
          name: (raw.proposer as { name?: string }).name,
        },
      },
    };
  if (
    kind === RSVP_KIND &&
    (raw.sequence === undefined || sequence(raw.sequence)) &&
    (raw.status === "accepted" || raw.status === "declined") &&
    identity(raw.respondent)
  )
    return {
      kind,
      payload: {
        eventId: raw.eventId,
        sequence: raw.sequence ?? 0,
        status: raw.status,
        respondent: {
          pubkey: (raw.respondent as { pubkey: string }).pubkey,
          name: (raw.respondent as { name?: string }).name,
        },
      },
    };
  return null;
}

/** Mail lists newest first. Prefer the highest invitation revision, then newest reply. */
export function selectInboxReplay<
  T extends { envelope: { kind?: string | null; body?: string; from?: string } },
>(items: readonly T[]): T[] {
  const parsed = items.map((item) => {
    if (item.envelope.kind !== RSVP_KIND) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(item.envelope.body || "{}");
    } catch {
      return null;
    }
    const msg = parseCalendarMessage(RSVP_KIND, raw);
    return msg?.kind === RSVP_KIND ? msg.payload : null;
  });
  const best = new Map<string, { index: number; sequence: number }>();
  parsed.forEach((payload, index) => {
    if (!payload) return;
    const key = JSON.stringify([payload.eventId, items[index]?.envelope.from ?? null]);
    const prior = best.get(key);
    if (!prior || payload.sequence > prior.sequence)
      best.set(key, { index, sequence: payload.sequence });
  });
  return items.filter((item, index) => {
    const payload = parsed[index];
    if (!payload) return true;
    const key = JSON.stringify([payload.eventId, item.envelope.from]);
    return best.get(key)?.index === index;
  });
}

export function decide(
  local: {
    id: string;
    sequence?: number;
    organizer?: string;
    attendees?: { pubkey: string; rsvp?: string; invitedSequence?: number }[];
  } | null,
  msg: CalendarMessage,
  sender: { from: string; me: string },
): { action: "apply" | "ignore" | "card-only"; reason: string } {
  const reject = (reason: string) => ({ action: "ignore" as const, reason });
  if (msg.kind === INVITE_KIND || msg.kind === UPDATE_KIND) {
    if (!sender.from || msg.payload.organizer?.pubkey !== sender.from)
      return reject("sender is not payload organizer");
  }
  if (local && msg.payload.eventId !== local.id) return reject("different event");
  if (
    local &&
    (msg.kind === INVITE_KIND || msg.kind === UPDATE_KIND || msg.kind === CANCEL_KIND) &&
    sender.from !== local.organizer
  )
    return reject("sender is not held organizer");
  if (msg.kind === RSVP_KIND && msg.payload.respondent.pubkey !== sender.from)
    return reject("sender is not respondent");
  if (msg.kind === COUNTER_KIND && msg.payload.proposer.pubkey !== sender.from)
    return reject("sender is not proposer");
  if (!local) {
    if (
      msg.kind === UPDATE_KIND ||
      msg.kind === CANCEL_KIND ||
      msg.kind === RSVP_KIND ||
      msg.kind === COUNTER_KIND
    )
      return { action: "card-only", reason: "event is not held locally" };
    return { action: "card-only", reason: "invitation awaits response" };
  }
  if (msg.kind === RSVP_KIND || msg.kind === COUNTER_KIND) {
    if (local.organizer !== sender.me) return reject("recipient is not organizer");
    const attendee = local.attendees?.find((a) => a.pubkey === sender.from);
    if (!attendee) return reject("sender is not a current attendee");
    if (msg.kind === RSVP_KIND && msg.payload.sequence < (attendee.invitedSequence ?? 0))
      return reject("RSVP predates latest invitation");
    if (msg.kind === RSVP_KIND && msg.payload.sequence > (local.sequence ?? 0))
      return reject("RSVP answers an unknown revision");
    if (msg.kind === COUNTER_KIND && attendee.rsvp === "declined")
      return reject("attendee declined");
    if (msg.kind === RSVP_KIND && attendee.rsvp === msg.payload.status)
      return reject("RSVP unchanged");
  }
  if (msg.kind === UPDATE_KIND || msg.kind === CANCEL_KIND) {
    if (compareSequence(msg.payload.sequence, local.sequence) <= 0)
      return { action: "ignore", reason: "old or duplicate sequence" };
  }
  if (msg.kind === INVITE_KIND)
    return { action: "card-only", reason: "invitation awaits response" };
  if (msg.kind === COUNTER_KIND)
    return msg.payload.sequence === (local.sequence ?? 0)
      ? { action: "card-only", reason: "counter awaits organizer" }
      : reject("stale counter");
  return { action: "apply", reason: "current event" };
}
