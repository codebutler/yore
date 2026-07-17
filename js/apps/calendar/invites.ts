// Mail-integrated invites + RSVPs. Calendar reuses Mail's transport:
// invites are real Mail messages with `kind: 'calendar-invite'` and a
// JSON payload in the (signed) `body`. RSVPs are `kind: 'calendar-rsvp'`
// messages going the other way.
//
// Inbound RSVPs come in via Mail's TOPIC_RECEIVED bus event; we filter
// on envelope.kind and update the local event's attendee state.
//
// All shareable event fields are mirrored in the payload — the recipient
// can choose to materialize a local copy on Accept (organizer's id is
// preserved so future RSVPs reach the right calendar).

import { sendEnvelope } from "../../mail/api.ts";
import { on as busOn } from "../../bus.js";
import { TOPIC_RECEIVED } from "../../mail/net.ts";
import type { SignedMailEnvelope } from "../../mail/protocol.ts";
import {
  getEvent,
  updateEvent,
  createEvent,
  type CalendarEventRecord,
  type Attendee,
} from "./store.ts";
import {
  current as currentMailIdentity,
  loadOrCreate as loadMailIdentity,
} from "../../mail/identity.ts";

const INVITE_KIND = "calendar-invite";
const RSVP_KIND = "calendar-rsvp";

// The subset of a Mail identity invites.ts needs — matches identity.ts's
// (non-exported) MailIdentity shape structurally, so `currentMailIdentity()`'s
// return value (which carries an extra signingPrivateKey field) is assignable
// here without a cast.
interface InviteIdentity {
  signingPubkey: string;
  screenName: string;
}

// The Mail-envelope JSON payload for a calendar-invite. Mirrors invite-card.ts's
// own (non-exported) InvitePayload — each side of the Mail boundary keeps its
// own view of the wire shape (see preview-renderers.ts's doc comment). dtStart/
// dtEnd stay `string | number` so this type accepts both what invitePayload()
// below always sends (a number) and what invite-card.ts's more defensive
// payload type passes back into respondToInvite().
interface InvitePayload {
  eventId: string;
  title?: string;
  location?: string;
  notes?: string;
  category?: string;
  allDay?: boolean;
  dtStart: string | number;
  dtEnd: string | number;
  recur?: unknown;
  organizer?: { pubkey?: string; name?: string };
}

// A parsed calendar-rsvp payload arriving over the wire from a peer — the
// wire only carries structurally-typed JSON (no runtime enforcement from the
// sender), so it's read as `unknown` and narrowed with this guard before use,
// the same posture as protocol.ts's isSignedMailEnvelope.
interface RsvpPayload {
  eventId: string;
  status?: string;
  respondent?: { pubkey?: string; name?: string };
}
function isRsvpPayload(v: unknown): v is RsvpPayload {
  return !!v && typeof v === "object" && typeof (v as Record<string, unknown>).eventId === "string";
}

function invitePayload(event: CalendarEventRecord): InvitePayload {
  return {
    eventId: event.id,
    title: event.title || "",
    location: event.location || "",
    notes: event.notes || "",
    category: event.category || "other",
    allDay: !!event.allDay,
    dtStart: event.dtStart,
    dtEnd: event.dtEnd,
    recur: event.recur || null,
    organizer: { pubkey: event.organizer || "", name: event.organizerName || "" },
  };
}

export async function sendInvite(
  event: CalendarEventRecord,
  attendees: { pubkey: string; name: string }[],
) {
  await loadMailIdentity();
  const me = currentMailIdentity();
  // Stamp the organizer + ensure the local copy carries the attendees
  // list so RSVPs can be reconciled.
  const updatedEvent = await ensureOrganizer(event, me);
  const payload = invitePayload(updatedEvent);
  const results = [];
  for (const a of attendees) {
    try {
      const { id, msgId } = await sendEnvelope({
        to: a.pubkey,
        subject: "Invitation: " + (updatedEvent.title || "(untitled)"),
        body: JSON.stringify(payload),
        kind: INVITE_KIND,
      });
      results.push({ pubkey: a.pubkey, ok: true, id, msgId });
    } catch (e) {
      console.error("[calendar] invite send failed for", a.pubkey, e);
      results.push({ pubkey: a.pubkey, ok: false, error: String(e) });
    }
  }
  return results;
}

async function ensureOrganizer(
  event: CalendarEventRecord,
  me: InviteIdentity,
): Promise<CalendarEventRecord> {
  if (event.organizer && event.organizerName) return event;
  return updateEvent(event.id, {
    organizer: me.signingPubkey,
    organizerName: me.screenName || "",
  });
}

// Accept/Decline a received invite. Sends the RSVP back to the organizer
// via Mail. On Accept we also materialize a local copy of the event so
// the invitee's own calendar shows it.
export async function respondToInvite(
  payload: InvitePayload,
  status: string,
  me: InviteIdentity,
): Promise<void> {
  if (status !== "accepted" && status !== "declined") {
    throw new Error("respondToInvite: status must be accepted|declined");
  }
  const organizerPub = payload?.organizer?.pubkey;
  if (organizerPub && /^[0-9a-f]{64}$/i.test(organizerPub)) {
    await sendEnvelope({
      to: organizerPub,
      subject: "RE: " + (payload.title || ""),
      body: JSON.stringify({
        eventId: payload.eventId,
        status,
        respondent: { pubkey: me.signingPubkey, name: me.screenName || "" },
      }),
      kind: RSVP_KIND,
    });
  }
  if (status === "accepted") {
    const existing = getEvent(payload.eventId);
    if (!existing) {
      // dtStart/dtEnd arrive as `string | number` per InvitePayload (matching
      // invite-card.ts's more defensive typing); every real sender serializes
      // a number, so this is a no-op in practice and only normalizes a
      // hypothetical stringified value into the number the store requires.
      const dtStart =
        typeof payload.dtStart === "number" ? payload.dtStart : Number(payload.dtStart);
      const dtEnd = typeof payload.dtEnd === "number" ? payload.dtEnd : Number(payload.dtEnd);
      await createEvent({
        id: payload.eventId,
        title: payload.title,
        location: payload.location,
        notes: payload.notes,
        category: payload.category,
        allDay: payload.allDay,
        dtStart,
        dtEnd,
        recur: payload.recur || null,
        organizer: payload.organizer?.pubkey || "",
        organizerName: payload.organizer?.name || "",
        attendees: [{ pubkey: me.signingPubkey, name: me.screenName || "", rsvp: "accepted" }],
      });
    } else {
      const next: Attendee[] = [...(existing.attendees || [])].filter(
        (a) => a.pubkey !== me.signingPubkey,
      );
      next.push({ pubkey: me.signingPubkey, name: me.screenName || "", rsvp: "accepted" });
      await updateEvent(payload.eventId, { attendees: next });
    }
  }
}

// Ingest RSVPs from inbound Mail. Filters on envelope.kind; ignores
// everything else. Wired up by index.js at startup.
export function installRsvpListener() {
  return busOn(TOPIC_RECEIVED, async (arg: { id?: string; envelope?: SignedMailEnvelope }) => {
    const { envelope } = arg || {};
    if (!envelope || envelope.kind !== RSVP_KIND) return;
    let payload: unknown = null;
    try {
      payload = JSON.parse(envelope.body || "{}");
    } catch {
      return;
    }
    if (!isRsvpPayload(payload)) return;
    const event = getEvent(payload.eventId);
    if (!event) return;
    const respondentPub = payload.respondent?.pubkey || envelope.from;
    const next: Attendee[] = [...(event.attendees || [])].filter((a) => a.pubkey !== respondentPub);
    next.push({
      pubkey: respondentPub,
      name: payload.respondent?.name || envelope.fromName || "",
      rsvp: payload.status || "pending",
    });
    try {
      await updateEvent(payload.eventId, { attendees: next });
    } catch (e) {
      console.error("[calendar] RSVP ingest failed:", e);
    }
  });
}

export { INVITE_KIND, RSVP_KIND };
