// "Edit Away Message" dialog. Opens when the user picks "Away" from the
// Buddy List status dropdown, or when they explicitly invoke it from the
// dropdown after already being away. Persists the latest away message
// to prefs and sets status to away.
//
// Real pc-ui port: a small `mountWindow` site with a declarative body
// composed of widgets (Container/Span/Strong/Button + TextArea) for the
// labels + buttons + editable message. Singleton dialog — kept the
// existing module-level win cache (system window not in the registry —
// see "hand-cache" exception in CLAUDE.md). The textarea ref is captured
// in the build closure.

import { Container, Strong, Button, TextArea } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { current as currentIdentity, setPref } from "../../identity.js";
import { setStatus } from "../../buddies/presence.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
let mountPromise = null;
/** @type {{ textarea: HTMLTextAreaElement | null }} */
const refs = { textarea: null };

function AwayBody({ onCancel, onConfirm, areaRef }) {
  return Container(
    { class: "cb-talk-away" },
    Container({ class: "cb-talk-away-title" }, "Edit Away Message"),
    Container(
      { class: "cb-talk-away-hint" },
      "people who message you while you're away will see this:",
    ),
    TextArea({
      className: "cb-talk-away-message",
      rows: 4,
      placeholder: "I am away from my computer right now.",
      ref: areaRef,
      onKeyDown: (e) => {
        if (e.key === "Escape") onCancel();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onConfirm();
        }
      },
    }),
    // Solid's universal insert drops leading pre-built element children
    // when mixed with string siblings via variadic args; wrap each
    // legend pair in a `() => [...]` array child so Solid reconciles
    // them as a fragment.
    Container(
      { class: "cb-talk-away-vars" },
      () => [
        Strong({}, "%n"),
        " = their screen name  ·  ",
        Strong({}, "%d"),
        " = date  ·  ",
        Strong({}, "%t"),
        " = time",
      ],
    ),
    Container(
      { class: "cb-actions cb-talk-away-actions" },
      Button(
        { className: "cb-talk-away-cancel", onClick: onCancel },
        "Cancel",
      ),
      Button(
        {
          className: "cb-talk-away-go cb-talk-action-primary",
          onClick: onConfirm,
        },
        "I'm Away",
      ),
    ),
  );
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}

async function buildWindow() {
  win = await mountWindow({
    app: "buddies",
    title: "Edit Away Message",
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
        render(
          () =>
            AwayBody({
              onCancel: () => hideWindowGroup(mountedWin),
              onConfirm: confirmAway,
              areaRef: (el) => {
                refs.textarea = el;
              },
            }),
          root,
        );
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  return win;
}

async function confirmAway() {
  if (!refs.textarea) return;
  const msg = refs.textarea.value.trim() || "I am away from my computer right now.";
  await setPref("awayMessage", msg);
  await setStatus("away", msg);
  hideWindowGroup(win);
}

export async function open() {
  await mount();
  const id = currentIdentity();
  if (refs.textarea) refs.textarea.value = id?.prefs?.awayMessage || "";
  showWindowGroup(win);
  setTimeout(() => {
    if (refs.textarea) {
      refs.textarea.focus();
      refs.textarea.select();
    }
  }, 80);
}
