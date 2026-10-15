// Page's collab surface — coarse whole-document sync. Rich text has no
// fine-grained CRDT here, so the entire serialized editor body is the
// canonical synced value over Y.Text("html") (last-writer-wins on truly concurrent
// edits; the common case of people working in different spots round-trips
// fine). A versioned sibling tree snapshot is published for future peers but
// no client consumes it yet; old peers continue to read/write only HTML.
// Transport is handled by sdk/net/yorelink/internal/yorelink-doc.js.
//
// The binding reads/writes the editor through callbacks the app stamps on
// `entry` (collabRead → sanitized HTML string, collabWrite → re-render the
// editor from an HTML string), so this module never imports the editor's
// sanitizer directly.

import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import { applyTextDiff } from "../../sdk/net/yorelink/internal/text-diff.ts";
import { createPageBinding, type PageShareEntry } from "./share-binding.ts";

const collab = createYoreLink<PageShareEntry>({
  appId: "yore-page",
  scheme: "page",
  createBinding({ ydoc, entry, trace }) {
    return createPageBinding(ydoc, entry, applyTextDiff, trace);
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
