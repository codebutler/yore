// Invite popups. We show one window per pending invite; Accept joins the
// room (with optional password), Decline / Block dismiss.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { knock } from "./sounds.js";

let onAccept = null;
export function setOnAccept(fn) {
  onAccept = fn;
}

export async function showInvite({ fromName, fromPubkey: _fromPubkey, roomSlug, password }) {
  const win = await mountWindow({
    app: "buddies",
    title: "Chat Invitation",
    minimized: true,
    noMaximize: true,
    noResize: true,
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-invite"),
  });
  win.querySelector(".cb-talk-invite-from").textContent = fromName;
  win.querySelector(".cb-talk-invite-room").textContent = roomSlug.startsWith("#")
    ? roomSlug
    : "#" + roomSlug;
  win.querySelector(".cb-talk-invite-accept").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
    if (onAccept) onAccept({ roomSlug, password });
  });
  win.querySelector(".cb-talk-invite-decline").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
  });
  win.querySelector(".cb-talk-invite-block").addEventListener("click", () => {
    hideWindowGroup(win);
    win.remove();
    // Block lives in buddy list context; we don't have that wiring here yet.
  });
  showWindowGroup(win);
  knock();
}
