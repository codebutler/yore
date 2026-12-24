// Sheet's collab surface: cells, widths, heights and pictures are shared one by
// one (share-binding.ts), so what two people change at once merges.
// Transport: sdk/net/yorelink/internal/yorelink-doc.ts.

import { createYoreLink } from "../../sdk/net/yorelink/collab.ts";
import { createSheetBinding, type SheetShareEntry } from "./share-binding.ts";

const collab = createYoreLink<SheetShareEntry>({
  appId: "yore-sheet",
  scheme: "sheet",
  createBinding({ ydoc, entry, trace }) {
    return createSheetBinding(ydoc, entry, trace);
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
