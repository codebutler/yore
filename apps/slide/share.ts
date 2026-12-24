// Slide's collab surface: the deck is shared card by card and object by object
// (share-binding.ts), so what two people change at once merges. The card in
// view is deliberately NOT synced: each person goes through the deck alone.
// Transport: sdk/net/yorelink/internal/yorelink-doc.ts.

import { createYoreLink } from "../../sdk/net/yorelink/collab.ts";
import { createSlideBinding, type SlideShareEntry } from "./share-binding.ts";

export type { SlideShareEntry } from "./share-binding.ts";

const collab = createYoreLink<SlideShareEntry>({
  appId: "yore-slide",
  scheme: "slide",
  createBinding({ ydoc, entry, trace }) {
    return createSlideBinding(ydoc, entry, trace);
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
