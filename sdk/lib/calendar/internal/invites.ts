// Calendar's store-and-forward invitation loop over YorePost.
import {
  send as sendMail,
  watch as watchMail,
  list as listMail,
  type MailItem,
} from "../../../system/mail.ts";
import {
  getEvent,
  updateEvent,
  createEvent,
  deleteEvent,
  reloadEvents,
  type CalendarEventRecord,
  type Attendee,
} from "./store.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import {
  INVITE_KIND,
  UPDATE_KIND,
  CANCEL_KIND,
  COUNTER_KIND,
  RSVP_KIND,
  buildEventPayload,
  parseCalendarMessage,
  decide,
  describeEventChange,
  selectInboxReplay,
  type EventPayload,
  type CounterPayload,
} from "./invite-protocol.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

interface InviteIdentity {
  pubkey: string;
  screenName: string | null;
}
function trace(...parts: unknown[]): void {
  if (storage.get("yore.calendar.netDebug") === "1") console.debug("[calendar-net]", ...parts);
}
export function traceRejection(reason: string): void {
  trace("reject", reason);
}
async function deliver(
  kind: string,
  to: string,
  eventId: string,
  sequence: number,
  subject: string,
  payload: unknown,
): Promise<void> {
  trace("send", kind, eventId, sequence, to);
  await sendMail({ to, subject, body: JSON.stringify(payload), kind });
}
async function recipients(event: CalendarEventRecord): Promise<Attendee[]> {
  const me = await publicIdentity();
  return (event.attendees || []).filter((a) => a.pubkey !== me.pubkey && a.rsvp !== "declined");
}
export async function sendInvite(
  event: CalendarEventRecord | null,
  attendees: { pubkey: string; name: string }[],
) {
  const me = await publicIdentity();
  if (event === null) throw new TypeError("Event was removed before sending invitations");
  const updated = event.organizer
    ? event
    : await updateEvent(event.id, { organizer: me.pubkey, organizerName: me.screenName || "" });
  if (updated === null) throw new TypeError("Event was removed while preparing invitations");
  const payload = buildEventPayload(updated);
  return Promise.all(
    attendees.map(async (attendee) => {
      try {
        await deliver(
          INVITE_KIND,
          attendee.pubkey,
          updated.id,
          payload.sequence,
          "Invitation: " + (updated.title || "(untitled)"),
          payload,
        );
        return { pubkey: attendee.pubkey, ok: true };
      } catch (error) {
        console.error("[calendar] invite send failed for", attendee.pubkey, error);
        return { pubkey: attendee.pubkey, ok: false, error: String(error) };
      }
    }),
  );
}
export async function sendUpdate(
  event: CalendarEventRecord,
  excluded: string[] = [],
  previous?: CalendarEventRecord,
): Promise<void> {
  const payload = {
    ...buildEventPayload(event),
    change: previous ? describeEventChange(previous, event) : undefined,
  };
  await Promise.all(
    (await recipients(event))
      .filter((a) => !excluded.includes(a.pubkey))
      .map((a) =>
        deliver(
          UPDATE_KIND,
          a.pubkey,
          event.id,
          payload.sequence,
          "Updated: " + (event.title || "(untitled)"),
          payload,
        ),
      ),
  );
}
export async function sendCancel(event: CalendarEventRecord): Promise<void> {
  await sendCancelTo(event, await recipients(event), (event.sequence ?? 0) + 1);
}
export async function sendCancelTo(
  event: CalendarEventRecord,
  removed: Attendee[],
  sequence: number,
): Promise<void> {
  await Promise.all(
    removed.map((a) =>
      deliver(
        CANCEL_KIND,
        a.pubkey,
        event.id,
        sequence,
        "Cancelled: " + (event.title || "(untitled)"),
        { eventId: event.id, sequence },
      ),
    ),
  );
}
export async function sendCounter(
  event: CalendarEventRecord,
  dtStart: number,
  dtEnd: number,
): Promise<void> {
  const me = await publicIdentity();
  if (!event.organizer) throw new Error("Event has no organizer");
  const payload: CounterPayload = {
    eventId: event.id,
    sequence: event.sequence ?? 0,
    dtStart,
    dtEnd,
    proposer: { pubkey: me.pubkey, name: me.screenName || "" },
  };
  await deliver(
    COUNTER_KIND,
    event.organizer,
    event.id,
    payload.sequence,
    "New time proposed: " + (event.title || "(untitled)"),
    payload,
  );
}
export async function acceptCounter(payload: CounterPayload, from: string): Promise<void> {
  await reloadEvents();
  const event = getEvent(payload.eventId);
  const me = await publicIdentity();
  const decision = decide(event, { kind: COUNTER_KIND, payload }, { from, me: me.pubkey });
  if (!event || decision.action !== "card-only") {
    traceRejection(decision.reason);
    throw new Error("This proposal is no longer current");
  }
  const updated = await updateEvent(event.id, { dtStart: payload.dtStart, dtEnd: payload.dtEnd });
  if (updated === null) throw new TypeError("Event was removed while accepting the proposal");
  await sendUpdate(updated, [], event);
}
export async function respondToInvite(
  payload: EventPayload,
  status: "accepted" | "declined",
  me: InviteIdentity,
  from: string,
  /** The name the user knows the sender by, not the letter's own word. */
  fromName = "",
): Promise<void> {
  await reloadEvents();
  const existing = getEvent(payload.eventId);
  const decision = decide(existing, { kind: INVITE_KIND, payload }, { from, me: me.pubkey });
  if (decision.action === "ignore") {
    traceRejection(decision.reason);
    throw new Error("Invitation sender does not match organizer");
  }
  const organizer = payload.organizer?.pubkey;
  if (status === "accepted") {
    const shared = {
      title: payload.title,
      location: payload.location,
      notes: payload.notes,
      category: payload.category,
      allDay: payload.allDay,
      dtStart: payload.dtStart,
      dtEnd: payload.dtEnd,
      recur: payload.recur || null,
      exdates: payload.exdates || [],
      overrides: payload.overrides || {},
      meeting: payload.meeting || null,
      sequence: payload.sequence,
      organizer: organizer || "",
      organizerName: fromName,
    };
    const attendees = [{ pubkey: me.pubkey, name: me.screenName || "", rsvp: "accepted" }];
    if (existing) {
      const attendee = existing.attendees?.find((a) => a.pubkey === me.pubkey);
      if (attendee?.rsvp === "accepted" && (existing.sequence ?? 0) >= payload.sequence) {
        // The card may have been opened before the Inbox listener reached a
        // later update or cancellation. Still reconcile those letters below.
      } else if ((existing.sequence ?? 0) > payload.sequence)
        await updateEvent(existing.id, {
          attendees: (existing.attendees || []).map((a) =>
            a.pubkey === me.pubkey ? { ...a, rsvp: "accepted" } : a,
          ),
        });
      else
        await updateEvent(existing.id, {
          ...shared,
          attendees: existing.attendees?.length
            ? existing.attendees.map((a) =>
                a.pubkey === me.pubkey ? { ...a, rsvp: "accepted" } : a,
              )
            : attendees,
          privateNote: existing.privateNote,
          showTitleToBuddies: existing.showTitleToBuddies,
        });
    } else await createEvent({ id: payload.eventId, ...shared, attendees });
  } else if (existing && existing.organizer !== me.pubkey) {
    await deleteEvent(existing.id);
  }
  // The answer goes out once the calendar says the same.
  if (organizer && /^[0-9a-f]{64}$/i.test(organizer)) {
    await deliver(
      RSVP_KIND,
      organizer,
      payload.eventId,
      payload.sequence,
      "RE: " + (payload.title || ""),
      {
        eventId: payload.eventId,
        sequence: payload.sequence,
        status,
        respondent: { pubkey: me.pubkey, name: me.screenName || "" },
      },
    );
  }
  if (status === "accepted") await reconcileInbox(payload.eventId);
}
export async function respondToHeldEvent(
  event: CalendarEventRecord,
  status: "accepted" | "declined",
): Promise<void> {
  const me = await publicIdentity();
  await respondToInvite(
    buildEventPayload(event),
    status,
    me,
    event.organizer || "",
    event.organizerName,
  );
}

let queue: Promise<unknown> = Promise.resolve();
function enqueue(item: MailItem): Promise<unknown> {
  queue = queue
    .then(reloadEvents)
    .then(() => ingest(item))
    .catch((error: unknown) => console.error("[calendar] Inbox ingest failed:", error));
  return queue;
}
async function reconcileInbox(eventId: string): Promise<void> {
  const items = await listMail("Inbox");
  for (const item of items.reverse()) {
    const kind = item.envelope.kind || "";
    if (kind !== UPDATE_KIND && kind !== CANCEL_KIND) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(item.envelope.body || "{}");
    } catch {
      continue;
    }
    if (parseCalendarMessage(kind, raw)?.payload.eventId === eventId) await enqueue(item);
  }
}
async function ingest(item: MailItem): Promise<void> {
  const env = item.envelope;
  if (![UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND].includes(env.kind || "")) return;
  if (env.bodyState !== "open") {
    traceRejection("no text to read in " + String(env.kind));
    return;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(env.body || "{}");
  } catch {
    raw = null;
  }
  const message = parseCalendarMessage(env.kind || "", raw);
  if (!message) {
    traceRejection("malformed " + String(env.kind));
    return;
  }
  const event = getEvent(message.payload.eventId);
  const result = decide(event, message, { from: env.from, me: (await publicIdentity()).pubkey });
  trace(
    "receive",
    message.kind,
    message.payload.eventId,
    "sequence" in message.payload ? message.payload.sequence : "—",
    result.action,
    result.reason,
  );
  if (result.action === "ignore") traceRejection(result.reason);
  if (result.action !== "apply" || !event) return;
  try {
    if (message.kind === UPDATE_KIND || message.kind === CANCEL_KIND) {
      if (message.kind === CANCEL_KIND) await deleteEvent(event.id);
      else
        await updateEvent(event.id, {
          title: message.payload.title,
          location: message.payload.location,
          notes: message.payload.notes,
          category: message.payload.category,
          allDay: message.payload.allDay,
          dtStart: message.payload.dtStart,
          dtEnd: message.payload.dtEnd,
          recur: message.payload.recur,
          exdates: message.payload.exdates,
          overrides: message.payload.overrides,
          meeting: message.payload.meeting || null,
          id: event.id,
          sequence: message.payload.sequence,
          organizer: event.organizer,
          organizerName: env.fromName || event.organizerName,
          attendees: event.attendees,
          privateNote: event.privateNote,
          showTitleToBuddies: event.showTitleToBuddies,
        });
    } else if (message.kind === RSVP_KIND) {
      const next: Attendee[] = (event.attendees || []).map((a) =>
        a.pubkey === env.from
          ? {
              ...a,
              name: message.payload.respondent.name || a.name || env.fromName || "",
              rsvp: message.payload.status,
            }
          : a,
      );
      await updateEvent(event.id, { attendees: next });
    }
  } catch (error) {
    console.error("[calendar] mail ingest failed:", error);
  }
}
export function installInviteListener(): () => void {
  // Serialize the Inbox replay and live deliveries. Otherwise two async VFS
  // writes can both decide against the same old revision and land out of order.
  queue = queue
    .then(reloadEvents)
    .then(() => listMail("Inbox"))
    .then(async (items) => {
      for (const item of selectInboxReplay(items).reverse()) await ingest(item);
    })
    .catch((error: unknown) => console.error("[calendar] Inbox scan failed:", error));
  const watcher = watchMail((change) => {
    if (change.kind !== "received" || !change.item) return;
    const item = change.item;
    void enqueue(item);
  });
  return () => {
    watcher.cancel();
  };
}
export { INVITE_KIND, UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND };
