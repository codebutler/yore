// Pure YorePost calendar wire protocol. Keep this module headless: Mail, VFS,
// identity, and UI are deliberately outside the protocol boundary.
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
  organizer?: { pubkey: string; name?: string };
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
  organizer?: string;
  organizerName?: string;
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
    if (raw.overrides !== undefined && !object(raw.overrides)) return null;
    for (const key of ["title", "location", "notes", "category"] as const) {
      if (raw[key] !== undefined && typeof raw[key] !== "string") return null;
    }
    if (raw.allDay !== undefined && typeof raw.allDay !== "boolean") return null;
    return {
      kind,
      payload: {
        ...raw,
        sequence: (raw.sequence as number | undefined) ?? 0,
      } as unknown as EventPayload,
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
    return { kind, payload: raw as unknown as CounterPayload };
  if (
    kind === RSVP_KIND &&
    (raw.status === "accepted" || raw.status === "declined") &&
    identity(raw.respondent)
  )
    return { kind, payload: raw as unknown as RsvpPayload };
  return null;
}

export function decide(
  local: { id: string; sequence?: number } | null,
  msg: CalendarMessage,
): { action: "apply" | "ignore" | "card-only"; reason: string } {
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
  if (msg.payload.eventId !== local.id) return { action: "ignore", reason: "different event" };
  if (msg.kind === UPDATE_KIND || msg.kind === CANCEL_KIND) {
    if (compareSequence(msg.payload.sequence, local.sequence) <= 0)
      return { action: "ignore", reason: "old or duplicate sequence" };
  }
  if (msg.kind === INVITE_KIND)
    return { action: "card-only", reason: "invitation awaits response" };
  if (msg.kind === COUNTER_KIND) return { action: "card-only", reason: "counter awaits organizer" };
  return { action: "apply", reason: "current event" };
}
