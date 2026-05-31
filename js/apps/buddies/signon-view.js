// Sign-On window. Screen name + Sign On button, status + progress bar
// while we run the multi-step connect, error banner on failure with a
// retry path.
//
// Real pc-ui port: singleton dialog — kept the existing module-level win
// cache (system window not in the registry — see "hand-cache" exception
// in CLAUDE.md). Per-window reactive state (status text, error text,
// busy flag) lives in a createMutable inside the build closure, so the
// status / error / progress lines update reactively as setStatus /
// setError / setBusy are called from doSignOn. The screen-name input is
// captured by ref so doSignOn can read its value imperatively.
//
// Tree uses the intent-shaped widget catalog only: Box for grouping
// (the card / form / actions wrappers), Label for the wordmark +
// status + error + caption text, Icon for the BUZZ pager glyph,
// Button for the Sign On call-to-action, TextField for the name
// input. The progress bar is a Box-of-Boxes (the .cb-talk-
// progressbar / -fill chrome is pure CSS chrome).

import { createMutable } from "solid-js";
import { Box, Label, Icon, Button, TextField } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadOrCreate as loadIdentity, setScreenName } from "../../identity.js";
import { ensureOnline } from "../../network/index.js";
import { quitApp } from "../../app-registry.js";
import { joinLobby } from "../../buddies/net.js";
import { autogenScreenName } from "../../screen-names.js";
import { Field } from "./styled-helpers.js";

// Progress-bar marquee animation. Inlined keyframes — emotion supports
// raw @keyframes blocks inside the style object.
const SIGNON_PROGRESS_KEYFRAMES = {
  "@keyframes cb-talk-progress": {
    "0%": { left: "-30%" },
    "100%": { left: "100%" },
  },
};

let win = null;
let mountPromise = null;
let onSignedOn = null;
let onActionsReady = null;
/** @type {{ name: HTMLInputElement | null, state: any }} */
const refs = { name: null, state: null };

const ERROR_MESSAGES = {
  "network-unavailable": "Network is offline — could not sign on.",
  "storage-unavailable": "Could not sign on — local storage unavailable (private browsing?).",
  "relays-unreachable": "Could not reach the Buzz lobby.",
  cancelled: "Sign-on cancelled.",
};

// Discrete sign-on phase beats so it feels like the old AIM ceremony —
// each line lingers a moment instead of all flashing past at once.
const SIGNON_PHASE_FLOOR_MS = {
  contacting: 800,
  authing: 900,
  buddyList: 700,
  done: 400,
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function withFloor(ms, work) {
  const [result] = await Promise.all([work, sleep(ms)]);
  return result;
}

function setStatus(text) {
  if (!refs.state) return;
  refs.state.statusText = text || "";
}

export function setError(text) {
  if (!refs.state) return;
  refs.state.errorText = text || "";
}

function setBusy(busy) {
  if (!refs.state) return;
  refs.state.busy = !!busy;
}

async function doSignOn() {
  if (!refs.name) return;
  const name = refs.name.value.trim();
  if (!name) {
    setError("Please enter a screen name.");
    return;
  }
  await setScreenName(name);

  setError("");
  setBusy(true);
  setStatus("Signing on…");

  try {
    // The network service shows its own dial-up modal while connecting,
    // then resolves. After that the lobby-join itself is fast (no probe)
    // — the staged status messages + floor delays give the sign-on the
    // old AIM cadence instead of flashing past in 20ms.
    await ensureOnline();

    setStatus("Contacting BuzzNet…");
    await sleep(SIGNON_PHASE_FLOOR_MS.contacting);

    setStatus("Authenticating " + name + "…");
    await withFloor(SIGNON_PHASE_FLOOR_MS.authing, joinLobby({ onActionsReady }));

    setStatus("Loading buddy list…");
    await sleep(SIGNON_PHASE_FLOOR_MS.buddyList);

    setStatus("Signed on.");
    await sleep(SIGNON_PHASE_FLOOR_MS.done);
    setBusy(false);
    if (onSignedOn) onSignedOn();
  } catch (e) {
    setBusy(false);
    setStatus("");
    setError(ERROR_MESSAGES[e.code] || "Could not sign on.");
  }
}

function SignonBody({ state, nameRef }) {
  return Box(
    {
      // Sign-on card. The :host(:not([mobile])) override (width 220
      // / height auto) on the original .cb-talk-signon rule was the
      // desktop "compact card" form factor; pc-ui can't observe the
      // host attribute, so use a @media query that flips on the
      // desktop viewport-width breakpoint (matches isMobile()'s
      // 768px threshold).
      style: {
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        "@media (min-width: 769px)": { width: 220, height: "auto" },
      },
    },
    Box(
      {
        style: {
          flex: "1 1 auto",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px 20px",
          background: "rgb(var(--c-accent) / 0.06)",
          borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
          color: "rgb(var(--c-accent) / 0.9)",
          "@media (min-width: 769px)": { flex: "0 0 auto", padding: "22px 12px 16px" },
        },
      },
      // Pager glyph as the BUZZ branding. The asset lives under the
      // `pc/` icon set (not pixelarticons), so use the `pc:pager`
      // set-prefixed name so resolveIconUrl routes to the right path.
      // Render at 160 by default (Icon's `size` prop sets width+height
      // directly via inline style), then override with @media at the
      // desktop breakpoint via Box-wrapped child style — emotion's
      // inline override beats Icon's px-set width/height.
      Box(
        {
          style: {
            "@media (min-width: 769px)": {
              "& > span": { width: "96px !important", height: "96px !important" },
            },
          },
        },
        Icon({ name: "pc:pager", size: 160 }),
      ),
      Label({
        style: {
          marginTop: 20,
          fontFamily: "'VT323', monospace",
          fontSize: 20,
          letterSpacing: "0.06em",
          color: "rgb(var(--c-fg) / 0.75)",
          textAlign: "center",
          "@media (min-width: 769px)": { marginTop: 12, fontSize: 14 },
        },
        text: "BUZZ",
      }),
    ),
    Box(
      {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 14,
          padding: "20px 24px 8px",
          "@media (min-width: 769px)": { gap: 10, padding: "14px 14px 4px" },
        },
      },
      Field(
        {
          // Signon's bigger desktop label / mobile font tweak.
          style: {
            fontSize: 14,
            "@media (min-width: 769px)": { fontSize: 12 },
            "@media (max-width: 768px)": {
              "& input": { fontSize: 18, padding: "10px 12px" },
            },
          },
        },
        Label({ text: "Screen Name" }),
        TextField({
          autocomplete: "off",
          spellcheck: false,
          disabled: () => state.busy,
          onKeyDown: (e) => {
            if (e.key === "Enter") doSignOn();
          },
          ref: nameRef,
        }),
      ),
      // Status banner — Label with reactive text + hidden when empty.
      Label({
        style: {
          fontFamily: "'VT323', monospace",
          fontSize: 16,
          color: "rgb(var(--c-accent) / 0.9)",
          fontStyle: "italic",
          "@media (min-width: 769px)": { fontSize: 12 },
        },
        hidden: () => !state.statusText,
        text: () => state.statusText,
      }),
      // Progress bar — pure chrome (no editable state to convey). The
      // outer Box is the slot that shows/hides on busy; the inner
      // Box is the bar; the fill is an absolutely-positioned child
      // running the marquee keyframe.
      Box(
        { hidden: () => !state.busy },
        Box(
          {
            style: {
              height: 6,
              background: "rgb(var(--c-accent) / 0.06)",
              border: "1px solid rgb(var(--c-accent) / 0.3)",
              overflow: "hidden",
              position: "relative",
            },
          },
          Box({
            style: {
              ...SIGNON_PROGRESS_KEYFRAMES,
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: "30%",
              background: "rgb(var(--c-accent) / 0.4)",
              animation: "cb-talk-progress 1.4s linear infinite",
            },
          }),
        ),
      ),
      Label({
        style: {
          fontFamily: "'VT323', monospace",
          fontSize: 16,
          color: "rgb(var(--c-fg) / 0.9)",
          background: "rgb(var(--c-accent) / 0.06)",
          border: "1px solid rgb(var(--c-accent) / 0.3)",
          padding: "5px 7px",
          "@media (min-width: 769px)": { fontSize: 13 },
        },
        hidden: () => !state.errorText,
        text: () => state.errorText,
      }),
    ),
    Box(
      {
        style: {
          display: "flex",
          justifyContent: "stretch",
          padding: "12px 24px 28px",
          "@media (min-width: 769px)": {
            justifyContent: "flex-end",
            padding: "8px 14px 14px",
          },
        },
      },
      Button({
        style: {
          flex: "1 1 auto",
          minHeight: 48,
          fontSize: 16,
          "@media (min-width: 769px)": {
            flex: "0 0 auto",
            minHeight: 0,
            fontSize: "inherit",
          },
        },
        disabled: () => state.busy,
        onClick: doSignOn,
        label: () => (state.busy ? "Signing on…" : "Sign On"),
      }),
    ),
  );
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
export async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}

async function buildWindow() {
  // Per-window reactive UI state. Lives in this closure for the
  // lifetime of the cached singleton; the JS-driven setStatus /
  // setError / setBusy update fields directly and the body's
  // function-valued bindings re-flow.
  refs.state = createMutable({
    statusText: "",
    errorText: "",
    busy: false,
  });
  win = await mountWindow({
    app: "buddies",
    title: "Sign On",
    minimized: true,
    noMaximize: true,
    noResize: true,
    center: true,
    isolated: true,
    // × on the sign-on screen = full quit. The user isn't connected yet,
    // so there's nothing to "hide to" — the only sensible non-sign-on
    // state at this point is "Buddies is closed".
    onClose: () => quitApp("buddies"),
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
            SignonBody({
              state: refs.state,
              nameRef: (el) => {
                refs.name = el;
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
  const id = await loadIdentity();
  // Identity creates new records with screenName: null — fill a default
  // here (Buddies owns the autogen) so the user sees a name pre-filled
  // even on first sign-on. They can edit it before clicking Sign On.
  if (refs.name) refs.name.value = id.screenName || autogenScreenName();
  return win;
}

export async function show() {
  await mount();
  setError("");
  setStatus("");
  setBusy(false);
  showWindowGroup(win);
  setTimeout(() => refs.name?.focus(), 80);
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function setOnSignedOn(fn) {
  onSignedOn = fn;
}

// Called by index.js once we know the lobby room. Runs the moment
// Trystero actions are registered — before the WebRTC probe and any
// stabilization window — so recv handlers don't miss the first wave
// of presence broadcasts.
export function setOnActionsReady(fn) {
  onActionsReady = fn;
}

export function isVisible() {
  return !!(win && !win.classList.contains("minimized"));
}
