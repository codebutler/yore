// Renderer for `kind: 'calendar-invite'` Mail previews. Mail hands us the
// envelope and the body container element (via
// js/mail/preview-renderers.js's registry — see js/apps/calendar/index.ts's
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
// The card renders inside MAIL's window (js/apps/mail/mail-window.ts's
// `createMailPreview` hands us its `.hostEl()` element directly), which is a
// toolkit app — its shadow root already has the layered base sheets AND the
// toolkit's compiled styleRule sheet adopted, so the toolkit widgets built
// here (Button, Box, …) style correctly with zero extra plumbing. Mail is
// singleton/toolkit end-to-end now (no classic document-rooted preview path
// survives), so the "adopt into whatever root — Mail's shadow, or `document`
// otherwise" case the old CSS-adoption machinery hedged against no longer
// exists; this file needs no per-root stylesheet adoption at all.
//
// The container arrives as an opaque `unknown` handout (Mail's own driver
// hands it over via its preview-renderer registry — `PreviewRenderer`'s
// signature stays `unknown` on both sides by design, since the registry is
// envelope/host-shape-agnostic; see js/mail/preview-renderers.ts) — narrowed
// once to `Host` (it genuinely IS one: Mail's `createMailPreview` receives it
// from `.hostEl()` and forwards it straight through), and the built widget
// tree is handed back through it via `Widget.mountInto`, so this file is
// DOM-free end to end (#627 Phase 3): checked with the no-DOM lib by
// tsconfig.nodom.json.

import {
  Box,
  Span,
  Label,
  Button,
  rRgb,
  type RWidget as RetainedWidget,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import {
  requireCurrent as currentMailIdentity,
  loadOrCreate as loadMailIdentity,
} from "../../identity.ts";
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
// lives in js/mail/protocol.js).
interface EnvelopeSlice {
  body?: string;
  from?: string;
  fromName?: string;
}

function appendRow(card: Box, label: string, value: Widget | RetainedWidget): void {
  const row = new Box().gridCols("70px 1fr").gap(6).size(13);
  row.child(new Span(label).color(rRgb(0, 0, 0, 0.5)).size(12));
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
    const err = new Label()
      .text("(Could not parse invite payload.)")
      .color(rRgb(201, 58, 58))
      .italic();
    return new Box().child(err);
  }
  const invite = payload;

  const colorHex = categoryColor(invite.category || "");
  const colorValue = Number.parseInt(colorHex.slice(1), 16);
  const color = rRgb((colorValue >> 16) & 0xff, (colorValue >> 8) & 0xff, colorValue & 0xff);
  const card = new Box()
    .borderLeft(colorHex, 3)
    .bg("rgb(58 125 255 / 0.04)")
    .padX(12)
    .padY(8)
    .size(14)
    .flexCol()
    .gap(4);

  card.child(
    new Label()
      .text("You have been invited")
      .size(11)
      .uppercase()
      .color(color)
      .letterSpacing(0.05)
      .weight(700),
  );

  card.child(
    new Label()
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
  appendRow(card, "When", new Span(whenText));

  if (invite.location) {
    appendRow(card, "Where", new Span(invite.location));
  }

  const orgName = invite.organizer?.name || env?.fromName || "(unknown)";
  const orgPub = invite.organizer?.pubkey || env?.from || "";
  appendRow(card, "From", new Span(orgName + (orgPub ? " · " + orgPub.slice(0, 12) + "…" : "")));

  const catValue = new Box().flexRow().items("center");
  catValue.child(new Box().w(10).h(10).rounded(2).bg(colorHex).mR(2));
  catValue.child(new Span(" " + (categoryFor(invite.category || "")?.label || "")));
  appendRow(card, "Category", catValue);

  if (invite.notes) {
    card.child(
      new Box()
        .mT(4)
        .padX(8)
        .padY(4)
        .bg("rgba(0, 0, 0, 0.04)")
        .size(13)
        .whiteSpace("pre-wrap")
        .text(invite.notes),
    );
  }

  const status = new Label()
    .size(12)
    .color(rRgb(0, 0, 0, 0.55))
    .minH(16);
  card.child(status);

  // The Accept/Decline rest-state colors are pinned regardless of hover —
  // the classic CSS locked them with `!important` (beating base.css's
  // `button:hover`/`:active` accent wash), so hover/active here re-assert
  // the same literal color instead of the Button default's accent wash.
  const acceptColor = { bg: "rgb(44 168 95 / 0.18)", border: "rgb(44 168 95 / 0.5)" };
  const declineColor = { bg: "rgb(201 58 58 / 0.12)", border: "rgb(201 58 58 / 0.4)" };
  const acceptBtn = new Button("Accept")
    .minW(0)
    .h(22)
    .padX(8)
    .padY(0)
    .lineHeight(1)
    .rounded(2)
    .bg(acceptColor.bg)
    .border(acceptColor.border)
    .hover((b) => b.bg(acceptColor.bg))
    .active((b) => b.bg(acceptColor.bg));
  const declineBtn = new Button("Decline")
    .minW(0)
    .h(22)
    .padX(8)
    .padY(0)
    .lineHeight(1)
    .rounded(2)
    .bg(declineColor.bg)
    .border(declineColor.border)
    .hover((b) => b.bg(declineColor.bg))
    .active((b) => b.bg(declineColor.bg));

  const respond = async (kind: "accepted" | "declined") => {
    acceptBtn.disabled(true);
    declineBtn.disabled(true);
    status.text(kind === "accepted" ? "Accepting…" : "Declining…");
    try {
      await loadMailIdentity();
      const me = currentMailIdentity();
      await respondToInvite(invite, kind, me);
      status.text(kind === "accepted" ? "Added to your calendar." : "Declined.");
    } catch (e) {
      console.error("[calendar] RSVP failed:", e);
      const message = e instanceof Error ? e.message : String(e);
      status.text("Failed: " + message);
      acceptBtn.disabled(false);
      declineBtn.disabled(false);
    }
  };
  acceptBtn.onClick(() => void respond("accepted"));
  declineBtn.onClick(() => void respond("declined"));

  card.child(new Box().flexRow().gap(6).mT(4).children([acceptBtn, declineBtn]));

  return new Box().padY(8).child(card);
}
