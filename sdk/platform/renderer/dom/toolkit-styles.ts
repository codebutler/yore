// Renderer-owned handoff for the toolkit's shared style resource.
//
// The toolkit produces the resource; the DOM renderer consumes it. Keeping
// the one-value capability here avoids a renderer import back into sdk/gui.

import type { StyleSheetResource } from "./stylesheets.ts";

let resource: StyleSheetResource | null = null;

export function setToolkitStyleSheet(value: StyleSheetResource): void {
  resource = value;
}

export function toolkitStyleSheet(): StyleSheetResource | null {
  return resource;
}
