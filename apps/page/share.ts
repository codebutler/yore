// Page's collab surface. What is shared is the page itself: its letters with
// their look, and its blocks and objects by id (share-document.ts). The binding
// (share-binding.ts) sends what was changed here and shows what the others did.
// A page that cannot be said so, or one of a host with an older Yore, is shared
// as HTML (share-html.ts); the host translates for older guests
// (share-older.ts). Transport is handled by
// sdk/net/yorelink/internal/yorelink-doc.ts.
//
// The binding reads and shows the editor through callbacks the app stamps on
// `entry`, so this module never imports the editor's sanitizer directly.

import { createYoreLink } from "../../sdk/net/yorelink/collab.ts";
import { createPageBinding, type PageShareEntry } from "./share-binding.ts";
import { sharedPage } from "./share-document.ts";
import { choosePageForm } from "./share-form.ts";
import { sayNewer, serveOlderGuests } from "./share-older.ts";
import { isTooLarge } from "./share-size.ts";

const collab = createYoreLink<PageShareEntry>({
  appId: "yore-page",
  scheme: "page",
  createBinding({ ydoc, awareness, entry, trace, fault }) {
    const binding = createPageBinding({
      ydoc,
      entry,
      forms: choosePageForm,
      trace,
      onFault: (error) => {
        fault(isTooLarge(error) ? "too-large" : "fault");
      },
    });
    sayNewer(awareness);
    let older: { stop: () => void } | null = null;
    return {
      ...binding,
      async seed() {
        await binding.seed();
        if (sharedPage(ydoc).isHere()) older = serveOlderGuests({ ydoc, awareness, entry, trace });
      },
      unobserve() {
        older?.stop();
        return binding.unobserve();
      },
    };
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
