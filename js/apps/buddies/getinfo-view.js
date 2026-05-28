// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "./presence.js";
import { warnLevel } from "./warnings.js";

export async function open(pubkey) {
  const win = await mountWindow({
    app: "buddies",
    title: "Get Info",
    minimized: true,
    noMaximize: true,
    noResize: true,
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-getinfo"),
  });
  const icon = /** @type {HTMLImageElement} */ (win.querySelector(".cb-talk-getinfo-icon"));
  identiconSvg(pubkey, 48).then((svg) => {
    icon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  const peerId = findPeerByPubkey(pubkey);
  const rec = peerId ? getRecord(peerId) : null;
  win.querySelector(".cb-talk-getinfo-name").textContent = rec?.screenName || "(unknown)";
  win.querySelector(".cb-talk-getinfo-status").textContent = rec ? rec.status : "offline";
  win.querySelector(".cb-talk-getinfo-profile").textContent = rec?.profile || "(no profile)";
  win.querySelector(".cb-talk-getinfo-pubkey").textContent = pubkey;
  const level = await warnLevel(pubkey);
  win.querySelector(".cb-talk-getinfo-warn").textContent = level + "%";
  showWindowGroup(win);
}
