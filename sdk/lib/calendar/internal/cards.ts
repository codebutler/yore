// The cards Mail draws for the calendar's letters: an invitation with Accept
// and Decline, a shared calendar with Add to Calendar, and the updates,
// cancellations, counter-proposals and replies. The desktop's composition
// root registers `CALENDAR_LETTER_KINDS` with Mail's preview registry, and
// this module loads with the first such letter shown: Accept adds the event
// whether or not a program has the calendar open.

import { registerPreviewRenderer } from "../../../system/mail/previews.ts";
import { SHARE_KIND } from "./calendar-share.ts";
import { renderCalendarNotice, renderInviteCard } from "./invite-card.ts";
import {
  CANCEL_KIND,
  COUNTER_KIND,
  INVITE_KIND,
  RSVP_KIND,
  UPDATE_KIND,
} from "./invite-protocol.ts";
import { renderShareCard } from "./share-card.ts";
import { loadAll, watchVfs } from "./store.ts";

/** Registers the calendar's cards (the store is read first and followed, so a card knows the events already here). */
export async function registerCalendarCards(): Promise<void> {
  await loadAll();
  // Calendar may be a program of its own, which changes the same files.
  watchVfs();
  registerPreviewRenderer(INVITE_KIND, renderInviteCard);
  registerPreviewRenderer(SHARE_KIND, renderShareCard);
  for (const kind of [UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND])
    registerPreviewRenderer(kind, (envelope) => renderCalendarNotice(kind, envelope));
}
