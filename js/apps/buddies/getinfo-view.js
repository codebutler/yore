// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.
//
// Real pc-ui port: per-call fresh window, declarative widget tree
// (Container/Code). State (the resolved record + warn level) lives in
// the open() closure; the identicon SVG and warn level are resolved
// asynchronously and set on the refs. The identicon `<img>` is built
// imperatively via document.createElement — no pc-ui widget covers an
// arbitrary <img> with class/alt/width/height yet (flagged gap).

import { Container, Code } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "../../buddies/presence.js";
import { warnLevel } from "./warnings.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

// Imperative <img> — no widget yet for arbitrary class/alt/width/height
// images (flagged gap). The ref captures it so the async identiconSvg
// resolution can set src after mount.
function makeIdenticonImg(refsBag) {
  const img = document.createElement("img");
  img.className = "cb-talk-getinfo-icon cb-talk-identicon";
  img.alt = "";
  img.width = 48;
  img.height = 48;
  refsBag.icon = img;
  return img;
}

function GetInfoBody({ pubkey, rec, refsBag }) {
  return Container(
    { class: "cb-talk-getinfo" },
    Container(
      { class: "cb-talk-getinfo-head" },
      makeIdenticonImg(refsBag),
      Container(
        {},
        Container(
          { class: "cb-talk-getinfo-name" },
          rec?.screenName || "(unknown)",
        ),
        Container(
          { class: "cb-talk-getinfo-status" },
          rec ? rec.status : "offline",
        ),
      ),
    ),
    Container(
      { class: "cb-talk-getinfo-section" },
      Container({ class: "cb-talk-getinfo-label" }, "Profile"),
      Container(
        { class: "cb-talk-getinfo-profile cb-selectable" },
        rec?.profile || "(no profile)",
      ),
    ),
    Container(
      { class: "cb-talk-getinfo-section" },
      Container({ class: "cb-talk-getinfo-label" }, "Warning Level"),
      Container({
        class: "cb-talk-getinfo-warn",
        ref: (el) => {
          refsBag.warn = el;
        },
      }),
    ),
    Container(
      { class: "cb-talk-getinfo-section" },
      Container({ class: "cb-talk-getinfo-label" }, "Pubkey"),
      Code(
        { class: "cb-talk-getinfo-pubkey cb-selectable" },
        pubkey,
      ),
    ),
  );
}

export async function open(pubkey) {
  const peerId = findPeerByPubkey(pubkey);
  const rec = peerId ? getRecord(peerId) : null;
  /** @type {{ icon: HTMLImageElement | null, warn: HTMLElement | null }} */
  const refsBag = { icon: null, warn: null };

  const win = await mountWindow({
    app: "buddies",
    title: "Get Info",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => {
      const container = document.createElement("div");
      container.style.display = "contents";
      return container;
    },
    setup: (mountedWin, root) => {
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        render(() => GetInfoBody({ pubkey, rec, refsBag }), root);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  // Identicon + warn level resolve asynchronously; set them on the refs
  // captured during the synchronous render above.
  identiconSvg(pubkey, 48).then((svg) => {
    if (refsBag.icon) {
      refsBag.icon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    }
  });
  warnLevel(pubkey).then((level) => {
    if (refsBag.warn) refsBag.warn.textContent = level + "%";
  });
  showWindowGroup(win);
}
