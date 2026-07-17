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
import { getEvent, updateEvent, createEvent } from "./store.ts";
import {
  current as currentMailIdentity,
  loadOrCreate as loadMailIdentity,
} from "../../mail/identity.ts";

const INVITE_KIND = "calendar-invite";
const RSVP_KIND = "calendar-rsvp";

function invitePayload(event: {
  id: any;
  title: any;
  location: any;
  notes: any;
  category: any;
  allDay: any;
  dtStart: any;
  dtEnd: any;
  recur: any;
  organizer: any;
  organizerName: any;
}) {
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

export async function sendInvite(event: any, attendees: { pubkey: string; name: string }[]) {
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
  event: { organizer: any; organizerName: any; id: any },
  me: { signingPubkey: any; screenName: any },
) {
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
  payload: any,
  status: string,
  me: { signingPubkey: any; screenName: any },
) {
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
      await createEvent({
        id: payload.eventId,
        title: payload.title,
        location: payload.location,
        notes: payload.notes,
        category: payload.category,
        allDay: payload.allDay,
        dtStart: payload.dtStart,
        dtEnd: payload.dtEnd,
        recur: payload.recur || null,
        organizer: payload.organizer?.pubkey || "",
        organizerName: payload.organizer?.name || "",
        attendees: [{ pubkey: me.signingPubkey, name: me.screenName || "", rsvp: "accepted" }],
      });
    } else {
      const next = [...(existing.attendees || [])].filter((a) => a.pubkey !== me.signingPubkey);
      next.push({ pubkey: me.signingPubkey, name: me.screenName || "", rsvp: "accepted" });
      await updateEvent(payload.eventId, { attendees: next });
    }
  }
}

// Ingest RSVPs from inbound Mail. Filters on envelope.kind; ignores
// everything else. Wired up by index.js at startup.
export function installRsvpListener() {
  return busOn(TOPIC_RECEIVED, async (arg: { envelope?: any }) => {
    const { envelope } = arg || {};
    if (!envelope || envelope.kind !== RSVP_KIND) return;
    let payload = null;
    try {
      payload = JSON.parse(envelope.body || "{}");
    } catch {
      return;
    }
    if (!payload?.eventId) return;
    const event = getEvent(payload.eventId);
    if (!event) return;
    const respondentPub = payload.respondent?.pubkey || envelope.from;
    const next = [...(event.attendees || [])].filter((a) => a.pubkey !== respondentPub);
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
