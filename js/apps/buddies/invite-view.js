// Invite popups. We show one window per pending invite; Accept joins the
// room (with optional password), Decline / Block dismiss.
//
// Real pc-ui port: each invite is a fresh (uncached) window with a
// declarative widget tree (Container/Strong/Button). Per-invite state
// lives in the showInvite() closure (no module-level mutable state aside
// from the single onAccept callback handle, set via setOnAccept by the
// orchestrator).

import { Container, Strong, Button } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { knock } from "../../buddies/sounds.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let onAccept = null;
export function setOnAccept(fn) {
  onAccept = fn;
}

function InviteBody({ fromName, roomLabel, onAccept: onAcc, onDecline, onBlock }) {
  return Container(
    { class: "cb-talk-invite" },
    Container({ class: "cb-talk-invite-title" }, "Chat Invitation"),
    // Solid's universal insert drops leading pre-built element children
    // when mixed with string siblings via variadic args; wrap the
    // sentence in a `() => [...]` array child so Solid reconciles it as
    // a fragment.
    Container(
      { class: "cb-talk-invite-body" },
      () => [
        Strong({ class: "cb-talk-invite-from" }, fromName),
        " has invited you to join ",
        Strong({ class: "cb-talk-invite-room" }, roomLabel),
        ".",
      ],
    ),
    Container(
      { class: "cb-actions cb-talk-invite-actions" },
      Button(
        { className: "cb-talk-button cb-talk-invite-decline", onClick: onDecline },
        "Decline",
      ),
      Button(
        { className: "cb-talk-button cb-talk-invite-block", onClick: onBlock },
        "Block",
      ),
      Button(
        { className: "cb-talk-button cb-talk-invite-accept", onClick: onAcc },
        "Accept",
      ),
    ),
  );
}

export async function showInvite({ fromName, fromPubkey: _fromPubkey, roomSlug, password }) {
  const roomLabel = roomSlug.startsWith("#") ? roomSlug : "#" + roomSlug;
  const win = await mountWindow({
    app: "buddies",
    title: "Chat Invitation",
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
      const dismiss = () => {
        hideWindowGroup(mountedWin);
        mountedWin.remove();
      };
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        render(
          () =>
            InviteBody({
              fromName,
              roomLabel,
              onAccept: () => {
                dismiss();
                if (onAccept) onAccept({ roomSlug, password });
              },
              onDecline: dismiss,
              // Block lives in buddy list context; we don't have that wiring here yet.
              onBlock: dismiss,
            }),
          root,
        );
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  showWindowGroup(win);
  knock();
}
