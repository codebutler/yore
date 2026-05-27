// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "../../buddies/presence.js";
import { warnLevel } from "./warnings.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

export async function open(pubkey) {
  // Fresh (uncached) window; capture its shadow content root in setup so
  // body queries don't hit the light-DOM chrome. Typed `any` so tsc
  // doesn't flag the setup-assigned value as possibly-null at use sites.
  let root = /** @type {any} */ (null);
  const win = await mountWindow({
    app: "buddies",
    title: "Get Info",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-getinfo"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  const icon = /** @type {HTMLImageElement} */ (root.querySelector(".cb-talk-getinfo-icon"));
  identiconSvg(pubkey, 48).then((svg) => {
    icon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  const peerId = findPeerByPubkey(pubkey);
  const rec = peerId ? getRecord(peerId) : null;
  root.querySelector(".cb-talk-getinfo-name").textContent = rec?.screenName || "(unknown)";
  root.querySelector(".cb-talk-getinfo-status").textContent = rec ? rec.status : "offline";
  root.querySelector(".cb-talk-getinfo-profile").textContent = rec?.profile || "(no profile)";
  root.querySelector(".cb-talk-getinfo-pubkey").textContent = pubkey;
  const level = await warnLevel(pubkey);
  root.querySelector(".cb-talk-getinfo-warn").textContent = level + "%";
  showWindowGroup(win);
}
