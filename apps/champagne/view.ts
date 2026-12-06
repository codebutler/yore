// A guest window's body: one host box the window's canvas fills. The guest
// draws its own Aqua frame, so the Yore window has no frame of its own
// (session.ts mounts it chromeless and client-decorated).

import { Box, type Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface GuestView {
  root: Window;
  host: Box;
}

function guestView(cx: ViewCx): GuestView {
  const host = new Box().grow().minW(0).minH(0).relative().clip();
  const root = cx.window;
  root.fill().child(host);
  return { root, host };
}

export function buildGuestView(window: Window): GuestView {
  return mountView(window, guestView).handle;
}
