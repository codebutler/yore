// "Edit Away Message" dialog. Opens when the user picks "Away" from the
// Buddy List status dropdown, or when they explicitly invoke it from the
// dropdown after already being away. Persists the latest away message
// to prefs and sets status to away.
//
// Real pc-ui port: a small `mountWindow` site with a declarative body
// composed of intent-shaped widgets (Box for grouping, Label for
// labels, Button for actions, TextArea for the editable message).
// The "%n" / "%d" / "%t" tokens in the var-legend were <strong> tags
// — now Labels with the .cb-talk-away-var class (CSS-styled accent
// color, declared in style.css). Singleton dialog — kept the existing
// module-level win cache (system window not in the registry — see
// "hand-cache" exception in CLAUDE.md). The textarea ref is captured
// in the build closure.

import { Box, Label, TextArea } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { current as currentIdentity, setPref } from "../../identity.js";
import { setStatus } from "../../buddies/presence.js";
import { DialogTitle, TalkButton } from "./styled-helpers.js";

// Inline emphasis token (%n/%d/%t in the var-legend). Inline so it
// flows in the sentence; Label widget defaults to display:block.
const AWAY_VAR_STYLE = {
  display: "inline",
  color: "rgb(var(--c-accent) / 0.9)",
  fontWeight: 400,
};

let win = null;
let mountPromise = null;
/** @type {{ textarea: HTMLTextAreaElement | null }} */
const refs = { textarea: null };

function AwayBody({ onCancel, onConfirm, areaRef }) {
  return Box(
    {
      style: {
        width: 380,
        padding: "14px 16px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      },
    },
    DialogTitle({ text: "Edit Away Message" }),
    Label({
      style: {
        fontFamily: "'VT323', monospace",
        fontSize: 12,
        color: "rgb(var(--c-fg) / 0.55)",
        letterSpacing: "0.02em",
      },
      text: "people who message you while you're away will see this:",
    }),
    TextArea({
      style: {
        width: "100%",
        fontFamily: "'Comic Neue', 'Comic Sans MS', cursive",
        fontWeight: 700,
        fontSize: 18,
        lineHeight: 1.35,
        padding: "10px 12px",
        border: "1px solid rgb(var(--c-accent) / 0.4)",
        background: "rgb(var(--c-accent) / 0.08)",
        color: "rgb(var(--c-accent) / 1)",
        resize: "vertical",
        minHeight: 90,
        boxSizing: "border-box",
        "&:focus": {
          outline: "1px solid rgb(var(--c-accent) / 0.6)",
          outlineOffset: -1,
        },
      },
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
    // them as a fragment. The "%n" / "%d" / "%t" tokens render as
    // inline Labels via AWAY_VAR_STYLE so the legend reads as one line.
    Box(
      {
        style: {
          fontFamily: "'VT323', monospace",
          fontSize: 12,
          color: "rgb(var(--c-fg) / 0.55)",
          letterSpacing: "0.02em",
        },
      },
      () => [
        Label({ style: AWAY_VAR_STYLE, text: "%n" }),
        " = their screen name  ·  ",
        Label({ style: AWAY_VAR_STYLE, text: "%d" }),
        " = date  ·  ",
        Label({ style: AWAY_VAR_STYLE, text: "%t" }),
        " = time",
      ],
    ),
    // Action row — mirrors the .cb-actions base utility (flex, gap 6,
    // justify-end) with the away-specific top border.
    Box(
      {
        style: {
          display: "flex",
          gap: 6,
          alignItems: "center",
          justifyContent: "flex-end",
          flex: "0 0 auto",
          paddingTop: 4,
          borderTop: "1px solid rgb(var(--c-accent) / 0.2)",
        },
      },
      TalkButton({
        onClick: onCancel,
        label: "Cancel",
      }),
      TalkButton({
        onClick: onConfirm,
        label: "I'm Away",
      }),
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
