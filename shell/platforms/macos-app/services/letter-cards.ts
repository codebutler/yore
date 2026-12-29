// The cards a Preview shows for letters: Calendar's invitations and Atlas's
// directions. The mail service reads the letter and checks its proof; the card
// runs here, in the app that shows it, as the app that owns its kind is a
// program of its own. What it changes are files that app watches. Given to an
// app whose program has a Preview.

import { registerPreviewSource } from "../../../../sdk/system/mail/internal/preview-sources.ts";
import { CALENDAR_LETTER_KINDS } from "../../../../sdk/lib/calendar/internal/letter-kinds.ts";
import { DIRECTIONS_KIND } from "../../../../apps/atlas/letter-kind.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindLetterCards: SingleAppBinding = (host) => {
  const releases = [
    registerPreviewSource(CALENDAR_LETTER_KINDS, async () => {
      const { registerCalendarCards } =
        await import("../../../../sdk/lib/calendar/internal/cards.ts");
      await registerCalendarCards();
    }),
    registerPreviewSource([DIRECTIONS_KIND], async () => {
      const [{ registerPreviewRenderer }, { renderDirectionsCard }] = await Promise.all([
        import("../../../../sdk/system/mail/previews.ts"),
        import("../../../../apps/atlas/mail-card.ts"),
      ]);
      registerPreviewRenderer(DIRECTIONS_KIND, renderDirectionsCard);
    }),
    host.provide("previews", {
      mount: async (slot, letter) =>
        (await import("../../../../sdk/system/mail/previews.ts")).mountLetterPreview(slot, letter),
    }),
  ];
  return () => {
    for (const release of releases.splice(0)) release();
  };
};
export default bindLetterCards;
