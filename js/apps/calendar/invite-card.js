// Renderer for `kind: 'calendar-invite'` Mail previews. Mail hands us
// the envelope and the body container; we fill it with an invite card
// (title, date, organizer, Accept/Decline buttons). Buttons call back
// into invites.respondToInvite to handle the RSVP + local materialization.
//
// Mail stays kind-agnostic — it just calls whatever renderer is
// registered for the envelope's kind. This file imports only the shared
// mail service (identity), never the Mail app module, so the Mail app
// carries no Calendar dependency.

import { importCss } from "../../css-import.js";
import {
  current as currentMailIdentity,
  loadOrCreate as loadMailIdentity,
} from "../../mail/identity.js";
import { respondToInvite } from "./invites.js";
import { categoryColor, categoryFor } from "./categories.js";
import { formatDateLong, formatTimeRange } from "./util/date.js";

// The card renders inside Mail's window, which is an isolated shadow root —
// so its CSS must be adopted into whatever root the card lands in (Mail's
// ShadowRoot when isolated, or `document` otherwise; both expose
// adoptedStyleSheets), NOT into Calendar's own shadow. Adopt once per root.
const inviteSheet = importCss(import.meta.url, "./invite-card.css");
const adoptedRoots = new WeakSet();

function ensureInviteSheet(host) {
  const root = host.getRootNode();
  if (!root || adoptedRoots.has(root)) return;
  adoptedRoots.add(root);
  inviteSheet.then((sheet) => {
    if (!root.adoptedStyleSheets.includes(sheet)) {
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    }
  });
}

export function renderInviteCard(env, host) {
  ensureInviteSheet(host);
  host.replaceChildren();
  host.classList.add("cal-invite-card-host");

  let payload = null;
  try {
    payload = JSON.parse(env.body || "{}");
  } catch {
    /* falls through to error state below */
  }

  if (!payload || !payload.eventId) {
    const err = document.createElement("div");
    err.className = "cal-invite-error";
    err.textContent = "(Could not parse invite payload.)";
    host.appendChild(err);
    return;
  }

  const card = document.createElement("div");
  card.className = "cal-invite-card";
  card.style.setProperty("--cal-invite-color", categoryColor(payload.category));

  const banner = document.createElement("div");
  banner.className = "cal-invite-banner";
  banner.textContent = "You have been invited";
  card.appendChild(banner);

  const title = document.createElement("div");
  title.className = "cal-invite-title";
  title.textContent = payload.title || "(untitled event)";
  card.appendChild(title);

  const start = new Date(payload.dtStart);
  // For all-day events `dtEnd` is end-exclusive (start of the day after
  // the last included day) — show the inclusive last day.
  const endRaw = new Date(payload.dtEnd);
  const endDisplay = payload.allDay ? new Date(endRaw.getTime() - 86_400_000) : endRaw;

  const when = document.createElement("div");
  when.className = "cal-invite-row";
  const whenLbl = document.createElement("span");
  whenLbl.className = "cal-invite-label";
  whenLbl.textContent = "When";
  const whenVal = document.createElement("span");
  whenVal.className = "cal-invite-value";
  whenVal.textContent =
    formatDateLong(start) +
    (payload.allDay && start.toDateString() !== endDisplay.toDateString()
      ? "  →  " + formatDateLong(endDisplay)
      : "") +
    "   " +
    formatTimeRange(start, endRaw, payload.allDay);
  when.appendChild(whenLbl);
  when.appendChild(whenVal);
  card.appendChild(when);

  if (payload.location) {
    const loc = document.createElement("div");
    loc.className = "cal-invite-row";
    const locLbl = document.createElement("span");
    locLbl.className = "cal-invite-label";
    locLbl.textContent = "Where";
    const locVal = document.createElement("span");
    locVal.className = "cal-invite-value";
    locVal.textContent = payload.location;
    loc.appendChild(locLbl);
    loc.appendChild(locVal);
    card.appendChild(loc);
  }

  const org = document.createElement("div");
  org.className = "cal-invite-row";
  const orgLbl = document.createElement("span");
  orgLbl.className = "cal-invite-label";
  orgLbl.textContent = "From";
  const orgVal = document.createElement("span");
  orgVal.className = "cal-invite-value";
  const orgName = payload.organizer?.name || env.fromName || "(unknown)";
  const orgPub = payload.organizer?.pubkey || env.from || "";
  orgVal.textContent = orgName + (orgPub ? " · " + orgPub.slice(0, 12) + "…" : "");
  org.appendChild(orgLbl);
  org.appendChild(orgVal);
  card.appendChild(org);

  const cat = document.createElement("div");
  cat.className = "cal-invite-row";
  const catLbl = document.createElement("span");
  catLbl.className = "cal-invite-label";
  catLbl.textContent = "Category";
  const catVal = document.createElement("span");
  catVal.className = "cal-invite-value";
  const catSwatch = document.createElement("span");
  catSwatch.className = "cal-invite-cat-swatch";
  catSwatch.style.background = categoryColor(payload.category);
  const catName = document.createTextNode(" " + categoryFor(payload.category).label);
  catVal.appendChild(catSwatch);
  catVal.appendChild(catName);
  cat.appendChild(catLbl);
  cat.appendChild(catVal);
  card.appendChild(cat);

  if (payload.notes) {
    const notes = document.createElement("div");
    notes.className = "cal-invite-notes";
    notes.textContent = payload.notes;
    card.appendChild(notes);
  }

  const status = document.createElement("div");
  status.className = "cal-invite-status";
  card.appendChild(status);

  const actions = document.createElement("div");
  actions.className = "cal-invite-actions";
  const acceptBtn = document.createElement("button");
  acceptBtn.type = "button";
  acceptBtn.className = "cal-btn cal-invite-accept";
  acceptBtn.textContent = "Accept";
  const declineBtn = document.createElement("button");
  declineBtn.type = "button";
  declineBtn.className = "cal-btn cal-invite-decline";
  declineBtn.textContent = "Decline";

  const respond = async (kind) => {
    acceptBtn.disabled = true;
    declineBtn.disabled = true;
    status.textContent = kind === "accepted" ? "Accepting…" : "Declining…";
    try {
      await loadMailIdentity();
      const me = currentMailIdentity();
      await respondToInvite(payload, kind, me);
      status.textContent = kind === "accepted" ? "Added to your calendar." : "Declined.";
    } catch (e) {
      console.error("[calendar] RSVP failed:", e);
      status.textContent = "Failed: " + (e?.message || e);
      acceptBtn.disabled = false;
      declineBtn.disabled = false;
    }
  };
  acceptBtn.addEventListener("click", () => respond("accepted"));
  declineBtn.addEventListener("click", () => respond("declined"));
  actions.appendChild(acceptBtn);
  actions.appendChild(declineBtn);
  card.appendChild(actions);

  host.appendChild(card);
}
