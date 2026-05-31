// Invite popups. We show one window per pending invite; Accept joins the
// room (with optional password), Decline / Block dismiss.
//
// Real pc-ui port: each invite is a fresh (uncached) window with a
// declarative tree of intent-shaped widgets (Box for grouping, Label
// for text — the bolded "from" / "room" names are Label variants, not
// raw <strong> tags; Button for actions). Per-invite state lives in
// the showInvite() closure (no module-level mutable state aside from
// the single onAccept callback handle, set via setOnAccept by the
// orchestrator).
//
// All chrome classes (.cb-talk-invite, .cb-talk-invite-title, …) are
// preserved as className hooks so the existing per-window stylesheet
// keeps matching.

import { Box, Label, Button } from "pc-ui";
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
  return Box(
    { className: "cb-talk-invite" },
    Label({ className: "cb-talk-invite-title", text: "Chat Invitation" }),
    // Solid's universal insert drops leading pre-built element children
    // when mixed with string siblings via variadic args; wrap the
    // sentence in a `() => [...]` array child so Solid reconciles it as
    // a fragment. The "from" + "room" names are emphasized — express as
    // Label variants (the styling lives in .cb-talk-invite-from /
    // .cb-talk-invite-room), not <strong> tags.
    Box(
      { className: "cb-talk-invite-body" },
      () => [
        Label({ className: "cb-talk-invite-from", text: fromName }),
        " has invited you to join ",
        Label({ className: "cb-talk-invite-room", text: roomLabel }),
        ".",
      ],
    ),
    Box(
      { className: "cb-actions cb-talk-invite-actions" },
      Button({
        className: "cb-talk-button cb-talk-invite-decline",
        onClick: onDecline,
        label: "Decline",
      }),
      Button({
        className: "cb-talk-button cb-talk-invite-block",
        onClick: onBlock,
        label: "Block",
      }),
      Button({
        className: "cb-talk-button cb-talk-invite-accept",
        onClick: onAcc,
        label: "Accept",
      }),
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
