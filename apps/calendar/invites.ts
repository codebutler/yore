// Calendar's store-and-forward invitation loop over YorePost.
import {
  send as sendMail,
  watch as watchMail,
  list as listMail,
  type MailItem,
} from "../../sdk/system/mail.ts";
import {
  getEvent,
  updateEvent,
  createEvent,
  deleteEvent,
  type CalendarEventRecord,
  type Attendee,
} from "./store.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import {
  INVITE_KIND,
  UPDATE_KIND,
  CANCEL_KIND,
  COUNTER_KIND,
  RSVP_KIND,
  buildEventPayload,
  parseCalendarMessage,
  decide,
  type EventPayload,
  type CounterPayload,
} from "./invite-protocol.ts";

interface InviteIdentity {
  pubkey: string;
  screenName: string | null;
}
function trace(...parts: unknown[]): void {
  if (storage.get("yore.calendar.netDebug") === "1") console.debug("[calendar-net]", ...parts);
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
  event: CalendarEventRecord,
  attendees: { pubkey: string; name: string }[],
) {
  const me = await publicIdentity();
  const updated = event.organizer
    ? event
    : await updateEvent(event.id, { organizer: me.pubkey, organizerName: me.screenName || "" });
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
): Promise<void> {
  const payload = buildEventPayload(event);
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
  const sequence = (event.sequence ?? 0) + 1;
  await Promise.all(
    (await recipients(event)).map((a) =>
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
export async function acceptCounter(payload: CounterPayload): Promise<void> {
  const event = getEvent(payload.eventId);
  const me = await publicIdentity();
  if (!event || event.organizer !== me.pubkey || (event.sequence ?? 0) !== payload.sequence)
    throw new Error("This proposal is no longer current");
  const updated = await updateEvent(event.id, { dtStart: payload.dtStart, dtEnd: payload.dtEnd });
  await sendUpdate(updated);
}
export async function respondToInvite(
  payload: EventPayload,
  status: "accepted" | "declined",
  me: InviteIdentity,
): Promise<void> {
  const organizer = payload.organizer?.pubkey;
  if (organizer && /^[0-9a-f]{64}$/i.test(organizer)) {
    await deliver(
      RSVP_KIND,
      organizer,
      payload.eventId,
      payload.sequence,
      "RE: " + (payload.title || ""),
      {
        eventId: payload.eventId,
        status,
        respondent: { pubkey: me.pubkey, name: me.screenName || "" },
      },
    );
  }
  const existing = getEvent(payload.eventId);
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
      sequence: payload.sequence,
      organizer: organizer || "",
      organizerName: payload.organizer?.name || "",
    };
    const attendees = [{ pubkey: me.pubkey, name: me.screenName || "", rsvp: "accepted" }];
    if (existing) {
      if ((existing.sequence ?? 0) > payload.sequence)
        await updateEvent(existing.id, { attendees });
      else
        await updateEvent(existing.id, { ...shared, attendees, privateNote: existing.privateNote });
    } else await createEvent({ id: payload.eventId, ...shared, attendees });
  } else if (existing && existing.organizer !== me.pubkey) {
    await deleteEvent(existing.id);
  }
}
export async function respondToHeldEvent(
  event: CalendarEventRecord,
  status: "accepted" | "declined",
): Promise<void> {
  const me = await publicIdentity();
  await respondToInvite(buildEventPayload(event), status, me);
}

export function installInviteListener(): () => void {
  const ingest = async (item: MailItem): Promise<void> => {
    const env = item.envelope;
    if (![UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND].includes(env.kind || "")) return;
    let raw: unknown;
    try {
      raw = JSON.parse(env.body || "{}");
    } catch {
      raw = null;
    }
    const message = parseCalendarMessage(env.kind || "", raw);
    if (!message) {
      trace("receive malformed", env.kind);
      return;
    }
    const event = getEvent(message.payload.eventId);
    const result = decide(event, message);
    trace(
      "receive",
      message.kind,
      message.payload.eventId,
      "sequence" in message.payload ? message.payload.sequence : "—",
      result.action,
      result.reason,
    );
    if (result.action !== "apply" || !event) return;
    try {
      if (message.kind === UPDATE_KIND || message.kind === CANCEL_KIND) {
        if (
          env.from !== event.organizer ||
          (message.kind === UPDATE_KIND && message.payload.organizer?.pubkey !== env.from)
        )
          return;
        if (message.kind === CANCEL_KIND) await deleteEvent(event.id);
        else
          await updateEvent(event.id, {
            ...message.payload,
            id: event.id,
            sequence: message.payload.sequence,
            organizer: event.organizer,
            organizerName: message.payload.organizer?.name || event.organizerName,
            attendees: event.attendees,
            privateNote: event.privateNote,
          });
      } else if (message.kind === RSVP_KIND) {
        if (
          message.payload.respondent.pubkey !== env.from ||
          event.organizer !== (await publicIdentity()).pubkey
        )
          return;
        const next: Attendee[] = [...(event.attendees || [])].filter((a) => a.pubkey !== env.from);
        next.push({
          pubkey: env.from,
          name: message.payload.respondent.name || env.fromName || "",
          rsvp: message.payload.status,
        });
        await updateEvent(event.id, { attendees: next });
      }
    } catch (error) {
      console.error("[calendar] mail ingest failed:", error);
    }
  };
  // Serialize the Inbox replay and live deliveries. Otherwise two async VFS
  // writes can both decide against the same old revision and land out of order.
  let queue = listMail("Inbox")
    .then(async (items) => {
      for (const item of items.reverse()) await ingest(item);
    })
    .catch((error: unknown) => console.error("[calendar] Inbox scan failed:", error));
  const watcher = watchMail((change) => {
    if (change.kind !== "received" || !change.item) return;
    const item = change.item;
    queue = queue
      .then(() => ingest(item))
      .catch((error: unknown) => console.error("[calendar] Inbox ingest failed:", error));
  });
  return () => watcher.cancel();
}
export { INVITE_KIND, UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND };
