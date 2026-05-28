// Invite popups. We show one window per pending invite; Accept joins the
// room (with optional password), Decline / Block dismiss.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { knock } from "../../buddies/sounds.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let onAccept = null;
export function setOnAccept(fn) {
  onAccept = fn;
}

export async function showInvite({ fromName, fromPubkey: _fromPubkey, roomSlug, password }) {
  // Each invite is a fresh (uncached) window; capture its shadow content
  // root in setup so body queries don't hit the light-DOM chrome. Typed
  // `any` so tsc doesn't flag the setup-assigned value as possibly-null.
  let root = /** @type {any} */ (null);
  const win = await mountWindow({
    app: "buddies",
    title: "Chat Invitation",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-invite"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  root.querySelector(".cb-talk-invite-from").textContent = fromName;
  root.querySelector(".cb-talk-invite-room").textContent = roomSlug.startsWith("#")
    ? roomSlug
    : "#" + roomSlug;
  root.querySelector(".cb-talk-invite-accept").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
    if (onAccept) onAccept({ roomSlug, password });
  });
  root.querySelector(".cb-talk-invite-decline").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
  });
  root.querySelector(".cb-talk-invite-block").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
    // Block lives in buddy list context; we don't have that wiring here yet.
  });
  showWindowGroup(win);
  knock();
}
