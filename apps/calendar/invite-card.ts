// Renderer for `kind: 'calendar-invite'` Mail previews. Mail hands us the
// envelope and the body container element (via
// sdk/system/mail/previews.js's registry — see apps/calendar/index.ts's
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

import {
  Box,
  Button,
  rgbColor as rgb,
  fr,
  px,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import { respondToInvite } from "./invites.ts";
import { categoryColor, categoryFor } from "./categories.ts";
import { formatDateLong, formatTimeRange } from "./util/date.ts";

// The slice of the invite payload this card reads (mirrors invites.js's
// `invitePayload()` — the calendar-invite envelope's JSON `body`).
interface InvitePayload {
  eventId: string;
  title?: string;
  location?: string;
  notes?: string;
  category?: string;
  allDay?: boolean;
  dtStart: string | number;
  dtEnd: string | number;
  organizer?: { pubkey?: string; name?: string };
}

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

  let payload: InvitePayload | null = null;
  try {
    payload = JSON.parse(env?.body || "{}");
  } catch {
    /* falls through to error state below */
  }

  if (!payload || !payload.eventId) {
    const err = new Text()
      .text("(Could not parse invite payload.)")
      .foreground(rgb(201, 58, 58))
      .italic();
    return new Box().child(err);
  }
  const invite = payload;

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

  const orgName = invite.organizer?.name || env?.fromName || "(unknown)";
  const orgPub = invite.organizer?.pubkey || env?.from || "";
  appendRow(
    card,
    "From",
    new Text(orgName + (orgPub ? " · " + orgPub.slice(0, 12) + "…" : "")).style("inline"),
  );

  const catValue = new Box().flexRow().items("center");
  catValue.child(new Box().w(10).h(10).rounded(2).background(color).mR(2));
  catValue.child(new Text(" " + (categoryFor(invite.category || "")?.label || "")).style("inline"));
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
      await respondToInvite(invite, kind, me);
      status.text(kind === "accepted" ? "Added to your calendar." : "Declined.");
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
