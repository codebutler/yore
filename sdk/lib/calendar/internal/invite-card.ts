// Renderer for `kind: 'calendar-invite'` Mail previews. Mail hands us the
// envelope and the body container element (via
// sdk/system/mail/previews.ts's registry — see cards.ts's
// `registerPreviewRenderer` call); we fill it with an invite card (title,
// date, organizer, category color, Accept/Decline buttons). Buttons call
// back into invites.respondToInvite to handle the RSVP + local
// materialization.
//
// Mail stays kind-agnostic — it just calls whatever renderer is registered
// for the envelope's kind. This file imports only the shared mail service
// (identity) plus calendar's own invites/categories/date modules, never the
// Mail app module, so the Mail app carries no Calendar dependency.
//
// The card is one retained widget subtree returned through Mail's kind-based
// preview registry. Mail owns its placement and lifecycle; this renderer owns
// only calendar-specific composition and actions.

import { errorText } from "../../../std/errors.ts";
import { shownName } from "../../../std/shown-name.ts";
import {
  Box,
  Button,
  rgbColor as rgb,
  accentColor,
  fr,
  px,
  type Widget,
  Style,
  Text,
} from "../../../gui/toolkit.ts";
import { publicIdentity, currentIdentity } from "../../../system/identity.ts";
import { respondToInvite, traceRejection } from "./invites.ts";
import { categoryColor, categoryFor } from "./categories.ts";
import { formatDateLong, formatTimeRange } from "./date.ts";

import {
  parseCalendarMessage,
  INVITE_KIND,
  UPDATE_KIND,
  CANCEL_KIND,
  COUNTER_KIND,
  RSVP_KIND,
  type EventPayload,
  decide,
} from "./invite-protocol.ts";
import { acceptCounter } from "./invites.ts";
import { getEvent } from "./store.ts";

// The slice of a mail envelope this renderer reads (the full protocol shape
// lives in sdk/system/mail/internal/protocol.js).
interface EnvelopeSlice {
  body?: string;
  from?: string;
  fromName?: string;
}

function appendRow(card: Box, label: string, value: Widget): void {
  const row = new Box()
    .gridTracks([px(70), fr(1)])
    .gap(6)
    .size(13);
  row.child(
    new Text(label)
      .style("inline")
      .foreground(rgb(0, 0, 0, 0.5))
      .size(12),
  );
  row.child(value);
  card.child(row);
}

export function renderInviteCard(envUnknown: unknown): Widget {
  const env = envUnknown as EnvelopeSlice | null | undefined;

  let message = null;
  try {
    message = parseCalendarMessage(INVITE_KIND, JSON.parse(env?.body || "{}"));
  } catch {
    /* malformed */
  }
  if (!message || message.kind !== INVITE_KIND) {
    const err = new Text()
      .text("(Could not parse invite payload.)")
      .foreground(rgb(201, 58, 58))
      .italic();
    return new Box().child(err);
  }
  const invite: EventPayload = message.payload;
  const decision = decide(getEvent(invite.eventId), message, {
    from: env?.from || "",
    me: currentIdentity()?.pubkey || "",
  });
  if (decision.action === "ignore") {
    traceRejection(decision.reason);
    return new Text(`Invitation rejected: ${decision.reason}.`);
  }

  const colorHex = categoryColor(invite.category || "");
  const colorValue = Number.parseInt(colorHex.slice(1), 16);
  const color = rgb((colorValue >> 16) & 0xff, (colorValue >> 8) & 0xff, colorValue & 0xff);
  const card = new Box()
    .borderLeft(color, 3)
    .background(rgb(58, 125, 255, 0.04))
    .padX(12)
    .padY(8)
    .size(14)
    .flexCol()
    .gap(4);

  card.child(
    new Text()
      .text("You have been invited")
      .size(11)
      .uppercase()
      .foreground(color)
      .letterSpacing(0.05)
      .weight(700),
  );

  card.child(
    new Text()
      .text(invite.title || "(untitled event)")
      .size(17)
      .weight(700),
  );

  const start = new Date(invite.dtStart);
  // For all-day events `dtEnd` is end-exclusive (start of the day after the
  // last included day) — show the inclusive last day.
  const endRaw = new Date(invite.dtEnd);
  const endDisplay = invite.allDay ? new Date(endRaw.getTime() - 86_400_000) : endRaw;
  const whenText =
    formatDateLong(start) +
    (invite.allDay && start.toDateString() !== endDisplay.toDateString()
      ? "  →  " + formatDateLong(endDisplay)
      : "") +
    "   " +
    formatTimeRange(start, endRaw, !!invite.allDay);
  appendRow(card, "When", new Text(whenText).style("inline"));

  if (invite.location) {
    appendRow(card, "Where", new Text(invite.location).style("inline"));
  }
  if (invite.meeting) appendRow(card, "Meet in", new Text("Buzz room").style("inline"));

  // The name the user knows the sender by, not the letter's own word.
  const orgName = shownName(env?.fromName) || "(unknown)";
  const orgPub = invite.organizer?.pubkey || env?.from || "";
  appendRow(
    card,
    "From",
    new Text(orgName + (orgPub ? " · " + orgPub.slice(0, 12) + "…" : "")).style("inline"),
  );

  const catValue = new Box().flexRow().items("center");
  catValue.child(new Box().w(10).h(10).rounded(2).background(color).mR(2));
  catValue.child(new Text(" " + (categoryFor(invite.category || "").label || "")).style("inline"));
  appendRow(card, "Category", catValue);

  if (invite.notes) {
    card.child(
      new Box()
        .mT(4)
        .padX(8)
        .padY(4)
        .background(rgb(0, 0, 0, 0.04))
        .size(13)
        .preWrap()
        .text(invite.notes),
    );
  }

  const status = new Text()
    .size(12)
    .foreground(rgb(0, 0, 0, 0.55))
    .minH(16);
  // A card drawn again after its answer (the reading pane rebuilds) still
  // says the event is on the calendar; an answer can still be changed.
  if (getEvent(invite.eventId)) status.text("On your calendar.");
  card.child(status);

  // The Accept/Decline rest-state colors are pinned regardless of hover —
  // the classic CSS locked them with `!important` (beating base.css's
  // `button:hover`/`:active` accent wash), so hover/active here re-assert
  // the same literal color instead of the Button default's accent wash.
  const acceptColor = { bg: rgb(44, 168, 95, 0.18), border: rgb(44, 168, 95, 0.5) };
  const declineColor = { bg: rgb(201, 58, 58, 0.12), border: rgb(201, 58, 58, 0.4) };
  const acceptBtn = new Button("Accept")
    .minW(0)
    .h(22)
    .padX(8)
    .padY(0)
    .lineHeight(1)
    .rounded(2)
    .background(acceptColor.bg)
    .border(acceptColor.border)
    .hover(new Style().background(acceptColor.bg))
    .active(new Style().background(acceptColor.bg));
  const declineBtn = new Button("Decline")
    .minW(0)
    .h(22)
    .padX(8)
    .padY(0)
    .lineHeight(1)
    .rounded(2)
    .background(declineColor.bg)
    .border(declineColor.border)
    .hover(new Style().background(declineColor.bg))
    .active(new Style().background(declineColor.bg));

  const respond = async (kind: "accepted" | "declined") => {
    acceptBtn.enabled(false);
    declineBtn.enabled(false);
    status.text(kind === "accepted" ? "Accepting…" : "Declining…");
    try {
      const me = await publicIdentity();
      await respondToInvite(invite, kind, me, env?.from || "", env?.fromName);
      status.text(
        kind === "accepted"
          ? getEvent(invite.eventId)
            ? "Added to your calendar."
            : "This event was cancelled; it is not on your calendar."
          : "Declined.",
      );
    } catch (e) {
      console.error("[calendar] RSVP failed:", e);
      const message = e instanceof Error ? e.message : String(e);
      status.text("Failed: " + message);
      acceptBtn.enabled(true);
      declineBtn.enabled(true);
    }
  };
  acceptBtn.onClick(() => void respond("accepted"));
  declineBtn.onClick(() => void respond("declined"));

  card.child(new Box().flexRow().gap(6).mT(4).children([acceptBtn, declineBtn]));

  return new Box().padY(8).child(card);
}

// Mail cards remain visible even when the local event has already gone away.
export function renderCalendarNotice(kind: string, envUnknown: unknown): Widget {
  const env = envUnknown as EnvelopeSlice | null | undefined;
  let message = null;
  try {
    message = parseCalendarMessage(kind, JSON.parse(env?.body || "{}"));
  } catch {
    /* malformed */
  }
  if (!message) return new Text("(Could not parse calendar message.)");
  const card = new Box()
    .borderLeft(accentColor(0.7), 3)
    .background(accentColor(0.06))
    .padX(12)
    .padY(8)
    .flexCol()
    .gap(5);
  const sender = shownName(env?.fromName) || "A participant";
  const subject = (env as EnvelopeSlice & { subject?: string }).subject || "";
  const title =
    message.kind === UPDATE_KIND
      ? message.payload.title || "(untitled event)"
      : subject.replace(/^(Cancelled|New time proposed|RE):\s*/, "") || "this event";
  let description = "Calendar message";
  if (message.kind === UPDATE_KIND) {
    const { change } = message.payload;
    description =
      change === "time"
        ? `${sender} moved ${title} to ${formatDateLong(new Date(message.payload.dtStart))} ${formatTimeRange(new Date(message.payload.dtStart), new Date(message.payload.dtEnd), !!message.payload.allDay)}.`
        : change === "location"
          ? `${sender} changed ${title}'s location to ${message.payload.location || "no location"}.`
          : change === "title"
            ? `${sender} renamed the event to ${title}.`
            : change === "recurrence"
              ? `${sender} changed the schedule for ${title}.`
              : `${sender} updated the details for ${title}.`;
  } else if (message.kind === CANCEL_KIND)
    description = `${sender} cancelled ${title}. ${getEvent(message.payload.eventId) ? "Your copy is still on your calendar." : "It is no longer on your calendar."}`;
  else if (message.kind === COUNTER_KIND)
    description = `${sender} proposed ${formatDateLong(new Date(message.payload.dtStart))} ${formatTimeRange(new Date(message.payload.dtStart), new Date(message.payload.dtEnd), false)} for ${title}.`;
  else if (message.kind === RSVP_KIND)
    description = `${sender} ${message.payload.status} ${title}.${getEvent(message.payload.eventId) ? "" : " The event is no longer on your calendar."}`;
  card.child(new Text(description).size(14));
  if (message.kind === UPDATE_KIND && message.payload.meeting)
    appendRow(card, "Meet in", new Text("Buzz room").style("inline"));
  if (
    message.kind === COUNTER_KIND &&
    !!getEvent(message.payload.eventId) &&
    decide(getEvent(message.payload.eventId), message, {
      from: env?.from || "",
      me: currentIdentity()?.pubkey || "",
    }).action === "card-only" &&
    currentIdentity()?.pubkey !== env?.from
  ) {
    const status = new Text().size(12);
    const accept = new Button("Accept new time").onClick(() => {
      accept.enabled(false);
      void acceptCounter(message.payload, env?.from || "")
        .then(() => status.text("Time changed; attendees notified."))
        .catch((error: unknown) => {
          status.text(errorText(error));
          accept.enabled(true);
        });
    });
    const decline = new Button("Decline").onClick(() => {
      accept.enabled(false);
      decline.enabled(false);
      status.text("Proposal declined.");
    });
    card.children([new Box().flexRow().gap(6).children([accept, decline]), status]);
  }
  return new Box().padY(8).child(card);
}
