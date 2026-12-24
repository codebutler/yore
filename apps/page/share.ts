// Page's collab surface: the serialized editor body is the synced value over
// Y.Text("html"). Each side sends what changed in it, word by word, and Yjs
// merges the HTML of both (share-binding.ts); a document of its own shape for
// the merge is #3121. A versioned tree snapshot travels beside it for a
// document its HTML cannot say whole; older Yore reads and writes only the HTML.
// Transport is handled by sdk/net/yorelink/internal/yorelink-doc.ts.
//
// The binding reads and shows the editor through callbacks the app stamps on
// `entry`, so this module never imports the editor's sanitizer directly.

import { createYoreLink } from "../../sdk/net/yorelink/collab.ts";
import { applyWordDiff } from "../../sdk/net/yorelink/collab.ts";
import { createPageBinding, type PageShareEntry } from "./share-binding.ts";

const collab = createYoreLink<PageShareEntry>({
  appId: "yore-page",
  scheme: "page",
  createBinding({ ydoc, entry, trace, fault }) {
    return createPageBinding(ydoc, entry, applyWordDiff, trace, fault);
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
