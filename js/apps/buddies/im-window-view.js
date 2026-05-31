// 1:1 IM window. One per active conversation, keyed by buddy pubkey.
// Renders incoming/outgoing messages with receipt state, smiley-replaced
// inline text, typing indicator, and per-message formatting toolbar.
//
// Real pc-ui port: each IM window has a declarative tree of
// intent-shaped widgets (Box for the shell + toolbar / input / action
// rows, Label for the typing indicator + button text labels, Icon for
// the format-toolbar + action-bar glyphs, Img for the smiley sprite
// and the buddy avatar). Button takes Icon + Label as children, not
// a Span-of-px-icon. The Color picker is a bare Box wrapping the
// catalog's Color widget (no FieldLabel needed — there's no caption
// to associate; the box is just the toolbar slot).
//
// The message rows themselves stay imperative (volume-heavy DOM
// mutation, receipt-icon swaps, status-row appends from
// presence-changed); the log element is captured via ref so rowFor /
// appendChild flows continue to work. The format-toolbar wiring
// routes through the shared `wireComposer` helper (unchanged).
//
// Per-window state lives in the per-pubkey openFor() closure and is
// stored in the windows Map. The Map keys are pubkeys; the values are
// the same imperative "state bag" shape every other helper here reads.

import { Box, Label, Icon, Img, Button, TextArea, Color } from "pc-ui";
import { resolveIconUrl, applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow, setWindowIcon } from "../../app-mount.js";
import {
  showWindowGroup,
  hideWindowGroup,
  requestAttention,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { current as currentIdentity } from "../../identity.js";
import { getLobbyActions, sign, newMsgId } from "../../buddies/net.js";
import { findPeerByPubkey, getRecord, TOPIC_PRESENCE_CHANGED } from "../../buddies/presence.js";
import { SELF } from "../../network/index.js";
import { on as busOn } from "../../bus.js";
import {
  addMessage,
  updateMessage,
  messagesFor,
  getMessage,
  getBuddy,
  setBuddy,
  removeBuddy,
} from "./storage.js";
import { smileyize } from "./smileys.js";
import { messageDing } from "../../buddies/sounds.js";
import { identiconSvg } from "./identicon.js";
import { wireComposer } from "./composer.js";
import * as buddyList from "./buddy-list-view.js";
import { ActionBtn, ActionBtnPrimary, Tool, ToolBox } from "./styled-helpers.js";
// Shared per-window stylesheet, adopted into each IM window's shadow root.

// ── Inline-style bags for the imperative message rows (rowFor /
// appendSystemRow). Used via the per-window emotion css() captured
// on state.css.

const MSG_ROW_STYLE = { margin: "2px 0", wordWrap: "break-word" };
const MSG_WHO_STYLE = {
  fontFamily: "'VT323', monospace",
  fontSize: 14,
  letterSpacing: "0.03em",
  marginRight: 6,
};
const MSG_WHO_SELF_COLOR = "rgb(var(--c-accent) / 1)";
const MSG_WHO_OTHER_COLOR = "rgb(var(--c-fg) / 0.85)";
const MSG_RECEIPT_STYLE = {
  fontFamily: "'VT323', monospace",
  fontSize: 12,
  color: "rgb(var(--c-fg) / 0.4)",
  marginLeft: 6,
  '&[data-state="delivered"]': { color: "rgb(var(--c-accent) / 0.7)" },
  '&[data-state="read"]': { color: "rgb(var(--c-accent) / 1)" },
};
const MSG_SYSTEM_STYLE = {
  margin: "4px 0",
  textAlign: "center",
  fontFamily: "'VT323', monospace",
  fontSize: 12,
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.5)",
  fontStyle: "italic",
  "&::before, &::after": { content: '" — "', color: "rgb(var(--c-accent) / 0.4)" },
};

const windows = new Map(); // pubkey -> { win, root, elements, ui state }

// Closing the IM window (× button) means "I'm done with this conversation
// for now" — drop our state + DOM so a future incoming message creates a
// fresh window. Without this the Map keeps a stale state pointing at a
// hidden cb-window, onIncoming takes the "window already exists" branch,
// and the message appends to nothing the user can see. Matches the
// chat-room-view close pattern.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  const pubkey = win?.dataset?.pubkey;
  if (!pubkey || !windows.has(pubkey)) return;
  // Defer to next microtask so the cb-window close animation isn't
  // disrupted by synchronous DOM removal in our cleanup.
  Promise.resolve().then(() => closeFor(pubkey));
});

function scope(pubkey) {
  return "dm:" + pubkey;
}

// Map a message receipt state to the Pixelarticons glyph that represents
// it. Returns a <span class="px-icon …">; callers replaceChildren() with
// the result so they don't accidentally accumulate icons.
function receiptIcon(state) {
  const ic = document.createElement("span");
  const name =
    state === "read"
      ? "check-double"
      : state === "delivered"
        ? "check"
        : state === "pending"
          ? "clock"
          : "more-h";
  applyIconMaskStyle(ic, name);
  return ic;
}

function renderText(body) {
  // smileyize() turns shortcodes (":)", "<3", etc.) into <img> elements
  // inside a DocumentFragment; everything else stays as text nodes.
  const span = document.createElement("span");
  span.appendChild(smileyize(body.text || ""));
  if (body.style) {
    if (body.style.bold) span.style.fontWeight = "bold";
    if (body.style.italic) span.style.fontStyle = "italic";
    if (body.style.underline) span.style.textDecoration = "underline";
    if (body.style.color) span.style.color = body.style.color;
  }
  return span;
}

function rowFor(stateArg, fromSelf, screenName, body, ts, msgId, stateBag) {
  const css = stateBag?.css;
  const row = document.createElement("div");
  // .cb-talk-msg / .cb-talk-msg-other markers kept so the read-
  // receipt scan (`querySelectorAll(".cb-talk-msg-other[data-msg-id]")`)
  // and the receipt-tooltip query (`.cb-talk-msg[data-msg-id]…`) still
  // find rows.
  const variantCls = fromSelf ? "cb-talk-msg-self" : "cb-talk-msg-other";
  row.className =
    "cb-talk-msg " + variantCls + (css ? " " + css(MSG_ROW_STYLE) : "");
  if (msgId) row.dataset.msgId = msgId;
  row.title = new Date(ts).toLocaleString();
  const who = document.createElement("span");
  who.className = css
    ? css({ ...MSG_WHO_STYLE, color: fromSelf ? MSG_WHO_SELF_COLOR : MSG_WHO_OTHER_COLOR })
    : "";
  who.textContent = screenName + ":";
  row.appendChild(who);
  row.appendChild(document.createTextNode(" "));
  row.appendChild(renderText(body));
  if (fromSelf) {
    const receipt = document.createElement("span");
    // .cb-talk-msg-receipt marker kept for the receipt-tooltip selector.
    receipt.className =
      "cb-talk-msg-receipt" + (css ? " " + css(MSG_RECEIPT_STYLE) : "");
    receipt.dataset.state = stateArg || "sending";
    receipt.appendChild(receiptIcon(stateArg));
    row.appendChild(receipt);
  }
  return row;
}

async function loadHistory(state) {
  const sc = scope(state.pubkey);
  const msgs = await messagesFor(sc, { limit: 200 });
  state.elements.log.replaceChildren();
  for (const m of msgs) {
    const fromSelf = m.direction === "out";
    const screenName = fromSelf ? currentIdentity().screenName : state.screenName || "(unknown)";
    const row = rowFor(m.state, fromSelf, screenName, m.body, m.ts, m.msgId, state);
    state.elements.log.appendChild(row);
  }
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
}

async function send(state) {
  const text = state.elements.text.value.trim();
  if (!text) return;
  const id = currentIdentity();
  // Messaging yourself: route to the network SELF target so the message
  // round-trips through receive — you see both the sent and the received
  // bubble — instead of waiting on a peer that can never be present.
  const isSelf = state.pubkey === id.signingPubkey;
  const peerId = isSelf ? SELF : findPeerByPubkey(state.pubkey);
  const msgId = newMsgId();
  const ts = Date.now();
  const style = {};
  if (state.fmt.bold) style.bold = true;
  if (state.fmt.italic) style.italic = true;
  if (state.fmt.underline) style.underline = true;
  if (state.fmt.color && state.fmt.color !== "#000000") style.color = state.fmt.color;
  const body = { text, style: Object.keys(style).length ? style : undefined };
  const sc = scope(state.pubkey);

  const initialState = peerId ? "sending" : "pending";
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.signingPubkey,
    body,
    state: initialState,
  });
  state.elements.log.appendChild(
    rowFor(initialState, true, id.screenName, body, ts, msgId, state),
  );
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
  state.elements.text.value = "";

  if (!peerId) {
    // Buddy is offline. Show a clearer pending hint; message will be
    // replayed automatically when they come online (see flushPendingFor).
    setReceiptTooltip(state, msgId, "Pending — will deliver when this user comes back online.");
    return;
  }

  await deliverNow({ msgId, body, ts, peerId, signingPrivateKey: id.signingPrivateKey });
  setStuckSendHint(state, msgId);
}

async function deliverNow({ msgId, body, ts, peerId, signingPrivateKey }) {
  const payload = { msgId, body, ts };
  const sig = await sign(payload, signingPrivateKey);
  const actions = getLobbyActions();
  if (!actions) return;
  try {
    await actions.sendIm({ ...payload, sig }, peerId);
  } catch (e) {
    console.warn("[Buddies] im send failed", e);
  }
}

function setReceiptTooltip(state, msgId, text) {
  const r = state?.elements?.log?.querySelector(
    `.cb-talk-msg[data-msg-id="${msgId}"] .cb-talk-msg-receipt`,
  );
  if (r) r.title = text;
}

function setStuckSendHint(state, msgId) {
  setTimeout(() => {
    const r = state?.elements?.log?.querySelector(
      `.cb-talk-msg[data-msg-id="${msgId}"] .cb-talk-msg-receipt`,
    );
    if (r && r.dataset.state === "sending") {
      r.title = "Couldn't connect to this user — they may be behind a firewall.";
    }
  }, 30_000);
}

// Re-send any messages still in 'sending'/'pending' state for the given
// peer. Called when a buddy who was previously offline comes online.
export async function flushPendingFor(pubkey) {
  const peerId = findPeerByPubkey(pubkey);
  if (!peerId) return;
  const id = currentIdentity();
  const sc = scope(pubkey);
  const msgs = await messagesFor(sc, { limit: 200 });
  const stuck = msgs.filter(
    (m) => m.direction === "out" && (m.state === "pending" || m.state === "sending"),
  );
  if (stuck.length === 0) return;
  console.log("[Buddies] flushing", stuck.length, "pending message(s) to", pubkey.slice(0, 12));
  for (const m of stuck) {
    await deliverNow({
      msgId: m.msgId,
      body: m.body,
      ts: m.ts,
      peerId,
      signingPrivateKey: id.signingPrivateKey,
    });
    // Mark as 'sending' so the UI flips off "pending" — the eventual
    // ack will move it to 'delivered'. If we never get an ack within
    // 30s the stuck-send hint surfaces.
    if (m.state === "pending") {
      await updateMessage(sc, m.ts, { state: "sending" });
      const win = windows.get(pubkey);
      if (win) updateReceipt(win, true, m.msgId, "sending");
    }
  }
}

// Update an outgoing row's receipt indicator in place. (rowFor renders
// each receipt with data-state; updateReceipt mutates the same element.)
function updateReceipt(state, fromSelf, msgId, newState) {
  const r = state.elements.log.querySelector(
    `.cb-talk-msg[data-msg-id="${msgId}"] .cb-talk-msg-receipt`,
  );
  if (!r) return;
  if (r.dataset.state === "read" && newState !== "read") return;
  r.dataset.state = newState;
  r.replaceChildren(receiptIcon(newState));
  if (newState === "sending") r.title = "";
}

// Throttled "typing pulse" — while the user is actively typing, send a
// signed `typing` action no more than once per TYPING_THROTTLE_MS. The
// recipient shows "X is typing…" and auto-hides after TYPING_VISIBLE_MS
// of silence, so we don't need an explicit "stopped" message.
const TYPING_THROTTLE_MS = 3000;
async function onTypingDetected(state) {
  const now = Date.now();
  if (state.lastTypingSentAt && now - state.lastTypingSentAt < TYPING_THROTTLE_MS) return;
  const peerId = findPeerByPubkey(state.pubkey);
  if (!peerId) return;
  state.lastTypingSentAt = now;
  const id = currentIdentity();
  const payload = { ts: now };
  const sig = await sign(payload, id.signingPrivateKey);
  const actions = getLobbyActions();
  if (!actions) return;
  try {
    await actions.sendTyping({ ...payload, sig }, peerId);
  } catch (e) {
    console.warn("[Buddies] typing send failed", e);
  }
}

// Receiver side: show "X is typing…" with an auto-hide timer that resets
// on every fresh pulse and fires after TYPING_VISIBLE_MS. Also cleared
// the moment a real message arrives from the same buddy.
const TYPING_VISIBLE_MS = 5000;
export function onTypingPulse(pubkey, screenName) {
  const state = windows.get(pubkey);
  if (!state) return;
  showTyping(state, screenName || state.screenName);
}

function showTyping(state, who) {
  const el = state.elements.typing;
  if (!el) return;
  el.textContent = (who || "Someone") + " is typing…";
  el.hidden = false;
  if (state.typingHideTimer) clearTimeout(state.typingHideTimer);
  state.typingHideTimer = setTimeout(() => hideTyping(state), TYPING_VISIBLE_MS);
}

function hideTyping(state) {
  if (state.typingHideTimer) {
    clearTimeout(state.typingHideTimer);
    state.typingHideTimer = null;
  }
  const el = state?.elements?.typing;
  if (el) {
    el.hidden = true;
    el.textContent = "";
  }
}

function attachHandlers(state) {
  const { elements } = state;
  state.composer = wireComposer(elements, {
    onSend: () => send(state),
    onTyping: () => onTypingDetected(state),
  });
  // Mirror the composer's fmt state onto state.fmt so the existing
  // send() code (which reads state.fmt.bold etc.) keeps working without
  // a deeper refactor.
  state.fmt = state.composer.fmt;
  elements.send.addEventListener("click", () => send(state));
  elements.warnBtn?.addEventListener("click", () => state.onWarn && state.onWarn(state.pubkey));
  elements.blockBtn?.addEventListener("click", () => state.onBlock && state.onBlock(state.pubkey));
  elements.infoBtn?.addEventListener(
    "click",
    () => state.onGetInfo && state.onGetInfo(state.pubkey),
  );
  elements.addBuddyBtn?.addEventListener("click", () => toggleBuddy(state));
}

// Flip the action button between Add Buddy and Remove Buddy based on
// the current saved-buddy state. Called on window open and after each
// toggle. A blocked record is treated as not-a-buddy here — block /
// unblock is a separate action (the Block button next to it). Reads
// the Icon + Label refs captured during ImBody render; swaps the
// mask-image URL on the Icon span and rewrites the label text.
async function refreshBuddyButton(state) {
  const btn = state.elements.addBuddyBtn;
  const iconEl = state.elements.addBuddyIcon;
  const labelEl = state.elements.addBuddyLabel;
  if (!btn) return;
  const existing = await getBuddy(state.pubkey);
  const isBuddy = !!(existing && !existing.blocked);
  if (iconEl) {
    const url = resolveIconUrl(isBuddy ? "px-user-x" : "px-user-plus");
    iconEl.style.maskImage = `url(${url})`;
    iconEl.style.webkitMaskImage = `url(${url})`;
  }
  if (labelEl) labelEl.textContent = isBuddy ? "Remove Buddy" : "Add Buddy";
  btn.title = isBuddy ? "Remove from buddy list" : "Add to buddy list";
}

async function toggleBuddy(state) {
  const existing = await getBuddy(state.pubkey);
  if (existing && !existing.blocked) {
    await removeBuddy(state.pubkey);
  } else {
    await setBuddy(state.pubkey, {
      screenName: state.screenName,
      addedTs: Date.now(),
      notes: "",
      blocked: false,
    });
  }
  await refreshBuddyButton(state);
  // Buddy list view shows the saved-buddies section — keep it in sync
  // with the change we just made. Best-effort: if the list isn't
  // mounted yet (rare; user toggling from an IM before opening the
  // buddy list), render() no-ops.
  buddyList.render();
}

let imCallbacks = { onWarn: null, onBlock: null, onGetInfo: null };
export function setCallbacks(cbs) {
  imCallbacks = { ...imCallbacks, ...cbs };
}

// Declarative IM-window body. The per-window `els` bag is populated by
// the ref callbacks below — every imperative helper (loadHistory,
// rowFor, attachHandlers, …) reads through it just like the template
// version did.
//
// Action-bar buttons render a vertical stack of (Icon, Label) — the
// `.cb-talk-actionbtn` chrome stacks them via flex-direction: column.
// Format-toolbar buttons are icon-only (no label child). The smiley
// button is a dotto-emoji <img> rendered through the Img widget; the
// avatar is the per-buddy identicon Img, src filled asynchronously
// from identiconSvg().
function ImBody({ els }) {
  return Box(
    {
      style: {
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        "@media (max-width: 768px)": { minWidth: 0, minHeight: 0 },
      },
    },
    // IM log — selectable text (user-select: text), scrolling chat area.
    Box({
      style: {
        flex: "1 1 auto",
        minHeight: 80,
        overflowY: "auto",
        padding: "6px 10px",
        background: "var(--bg-window)",
        fontFamily: "'Cairo', 'Geist Mono', sans-serif",
        fontSize: 13,
        lineHeight: 1.45,
        color: "rgb(var(--c-fg) / 0.9)",
        userSelect: "text",
        WebkitUserSelect: "text",
        "& *": { userSelect: "text", WebkitUserSelect: "text" },
        "@media (max-width: 768px)": { padding: "10px 14px", fontSize: 15 },
      },
      ref: (el) => (els.log = el),
    }),
    Box({
      style: {
        flex: "0 0 auto",
        padding: "2px 10px",
        fontFamily: "'VT323', monospace",
        fontSize: 12,
        fontStyle: "italic",
        color: "rgb(var(--c-fg) / 0.55)",
      },
      hidden: true,
      ref: (el) => (els.typing = el),
    }),
    Box(
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "4px 6px",
          borderTop: "1px solid rgb(var(--c-accent) / 0.2)",
          borderBottom: "1px solid rgb(var(--c-accent) / 0.2)",
          background: "rgb(var(--c-accent) / 0.04)",
          flex: "0 0 auto",
          "@media (max-width: 768px)": { gap: 6, padding: "6px 8px" },
        },
      },
      Tool(
        {
          "data-fmt": "bold",
          title: "Bold",
          ariaLabel: "Bold",
          ref: (el) => (els.fmtBold = el),
        },
        // Format glyphs live in hackernoon/solid/, not pixelarticons —
        // matches the .px-bold-solid → url(../img/icons/hackernoon/
        // solid/bold-solid.svg) mapping in css/icons.css.
        Icon({ name: "hackernoon/solid:bold-solid" }),
      ),
      Tool(
        {
          "data-fmt": "italic",
          title: "Italic",
          ariaLabel: "Italic",
          ref: (el) => (els.fmtItalic = el),
        },
        Icon({ name: "hackernoon/solid:italics-solid" }),
      ),
      Tool(
        {
          "data-fmt": "underline",
          title: "Underline",
          ariaLabel: "Underline",
          ref: (el) => (els.fmtUnderline = el),
        },
        Icon({ name: "hackernoon/solid:underline-solid" }),
      ),
      // Color-picker slot — ToolBox wrapper (no Button semantics);
      // the inner <input type=color> drives the bounds.
      ToolBox(
        { title: "Color" },
        Color({
          value: "#000000",
          ref: (el) => (els.color = el),
        }),
      ),
      Tool(
        {
          title: "Insert emoji",
          ariaLabel: "Insert emoji",
          "aria-haspopup": "true",
          "aria-expanded": "false",
          ref: (el) => (els.smileyBtn = el),
          // Tighten padding for the icon-only smiley button.
          style: {
            padding: "2px 4px",
            "@media (max-width: 768px)": { "& img": { width: 22, height: 22 } },
          },
        },
        Img({
          style: {
            display: "block",
            width: 16,
            height: 16,
            imageRendering: "pixelated",
          },
          src: "img/icons/dotto/smiling_face_with_smiling_eyes.svg",
          alt: "",
          width: 16,
          height: 16,
        }),
      ),
    ),
    Box(
      {
        style: {
          display: "flex",
          gap: 6,
          padding: "4px 6px",
          background: "rgb(var(--c-accent) / 0.04)",
          flex: "0 0 auto",
          "@media (max-width: 768px)": { padding: "8px 10px" },
        },
      },
      TextArea({
        style: {
          flex: 1,
          resize: "none",
          fontFamily: "'Cairo', 'Geist Mono', sans-serif",
          fontSize: 13,
          lineHeight: 1.4,
          padding: "4px 6px",
          "@media (max-width: 768px)": {
            fontSize: 16,
            padding: "8px 10px",
            minHeight: 44,
          },
        },
        rows: 3,
        ref: (el) => (els.text = el),
      }),
    ),
    Box(
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "6px 8px",
          borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
          background: "rgb(var(--c-accent) / 0.06)",
          flex: "0 0 auto",
          "@media (max-width: 768px)": {
            gap: 8,
            padding: "8px 10px calc(8px + env(safe-area-inset-bottom))",
          },
        },
      },
      Box(
        {
          style: {
            flex: "0 0 auto",
            width: 48,
            height: 48,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            marginRight: 6,
            border: "1px solid rgb(var(--c-accent) / 0.35)",
            background: "rgb(var(--c-accent) / 0.06)",
            padding: 1,
          },
          title: "",
          ref: (el) => (els.avatar = el),
        },
        Img({
          style: { display: "block", width: 44, height: 44, imageRendering: "pixelated" },
          alt: "",
          width: 44,
          height: 44,
          ref: (el) => (els.avatarImg = el),
        }),
      ),
      // Warn / Block / Add-buddy / Get-info: secondary actions. On mobile
      // they collapse via the per-button `@media (max-width: 768px)`
      // `display: none` override (matches the old `:host([mobile])
      // .cb-talk-im-warn { display: none }`).
      ActionBtn(
        {
          style: { "@media (max-width: 768px)": { display: "none" } },
          title: "Raise this user's warning level",
          ref: (el) => (els.warnBtn = el),
        },
        Icon({ name: "px-zap", size: 22 }),
        Label({ text: "Warn" }),
      ),
      ActionBtn(
        {
          style: { "@media (max-width: 768px)": { display: "none" } },
          title: "Block this user (local mute)",
          ref: (el) => (els.blockBtn = el),
        },
        Icon({ name: "px-cancel", size: 22 }),
        Label({ text: "Block" }),
      ),
      // Add/Remove Buddy toggles the icon mask + the label text
      // imperatively from refreshBuddyButton(). Capture the Icon span
      // + the Label span via refs so the toggle doesn't have to fish
      // them out by selector. Image's mask is set via style.maskImage
      // / webkitMaskImage (see writeImageSrc in the renderer);
      // refreshBuddyButton swaps the URL directly.
      ActionBtn(
        {
          style: { "@media (max-width: 768px)": { display: "none" } },
          title: "Add to buddy list",
          ref: (el) => (els.addBuddyBtn = el),
        },
        Icon({
          name: "px-user-plus",
          size: 22,
          ref: (el) => (els.addBuddyIcon = el),
        }),
        Label({
          text: "Add Buddy",
          ref: (el) => (els.addBuddyLabel = el),
        }),
      ),
      ActionBtn(
        {
          style: { "@media (max-width: 768px)": { display: "none" } },
          title: "Get Info",
          ref: (el) => (els.infoBtn = el),
        },
        Icon({ name: "px-info-box", size: 22 }),
        Label({ text: "Get Info" }),
      ),
      // Spacer pushes Send to the right edge.
      Box({ style: { flex: 1 } }),
      ActionBtnPrimary(
        {
          style: {
            "@media (max-width: 768px)": {
              minHeight: 48,
              padding: "0 18px",
              fontSize: 15,
              flexDirection: "row",
              gap: 6,
              "& .px-icon": { width: 20, height: 20 },
            },
          },
          title: "Send (Enter)",
          ref: (el) => (els.send = el),
        },
        Icon({ name: "px-send", size: 22 }),
        Label({ text: "Send" }),
      ),
    ),
  );
}

export async function openFor(pubkey, { focusInput = true, bringToFront = true } = {}) {
  let state = windows.get(pubkey);
  if (state) {
    showWindowGroup(state.win, { bringToFront });
    if (focusInput && bringToFront) state.elements.text?.focus();
    return state;
  }
  const record = getRecord(findPeerByPubkey(pubkey));
  const screenName = record?.screenName || "(unknown)";
  // The body ref-bag — populated synchronously by render() during setup.
  /** @type {any} */
  const els = {};
  const win = await mountWindow({
    app: "buddies",
    title: screenName,
    minimized: true,
    noMaximize: true,
    // Floor is the content's natural min size — cb-window measures
    // the body at `min-content` on resize start, so we don't have to
    // hand-pick pixels that track with content changes.
    minWidth: "content",
    minHeight: "content",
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
      const css = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      activeCss.current = css;
      // Stash per-window emotion css() onto the els bag so rowFor /
      // appendSystemRow (called outside setup) can mint emotion
      // classes for the imperative message DOM. state.css mirrors it
      // for the per-conversation helpers.
      els.css = css;
      try {
        render(() => ImBody({ els }), root);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  // Desktop opens at 440×380; mobile auto-maximize from app-mount fills
  // the viewport, so don't clobber its dimensions there.
  if (!isMobile()) {
    win.style.width = "440px";
    win.style.height = "380px";
  }
  // Tag the window so the TOPIC_BEFORE_CLOSE listener at the top of this
  // file can identify which Map entry to drop when the user clicks ×.
  win.dataset.pubkey = pubkey;
  state = {
    win,
    elements: els,
    // Mirror the per-window emotion css() onto state so rowFor /
    // appendSystemRow can mint classes from the appendSystemRow path
    // (which receives `state`, not `els`).
    css: els.css,
    pubkey,
    screenName,
    lastStatus: record?.status || "offline",
    fmt: { bold: false, italic: false, underline: false, color: "#000000" },
    onWarn: imCallbacks.onWarn,
    onBlock: imCallbacks.onBlock,
    onGetInfo: imCallbacks.onGetInfo,
  };
  windows.set(pubkey, state);
  els.avatar.title = screenName;
  // The identicon doubles as the window/taskbar icon. The body avatar
  // gets the 44px URL; the title-bar/task-button icon goes through
  // setWindowIcon() so task-buttons.js picks it up.
  identiconSvg(pubkey, 44).then((svg) => {
    const url = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    els.avatarImg.src = url;
  });
  identiconSvg(pubkey, 16).then((svg) => {
    setWindowIcon(win, "data:image/svg+xml;utf8," + encodeURIComponent(svg));
  });
  attachHandlers(state);
  refreshBuddyButton(state);
  await loadHistory(state);
  // Fire read receipts when window has focus + messages visible.
  win.addEventListener("focus", () => emitReadReceipts(state));
  showWindowGroup(win, { bringToFront });
  if (focusInput && bringToFront) setTimeout(() => els.text?.focus(), 80);
  emitReadReceipts(state); // initial pass for already-on-screen messages
  return state;
}

// Drop a closed IM window's state + DOM. Called by the TOPIC_BEFORE_CLOSE
// listener at the top of this file when the user clicks × on an IM
// window. Future incoming messages from this buddy will create a fresh
// window via openFor.
function closeFor(pubkey) {
  const state = windows.get(pubkey);
  if (!state) return;
  windows.delete(pubkey);
  try {
    hideWindowGroup(state.win);
  } catch {}
  state.win.remove();
}

async function emitReadReceipts(state) {
  const id = currentIdentity();
  if (!id.prefs.sendReadReceipts) return;
  const isSelf = state.pubkey === id.signingPubkey;
  const peerId = isSelf ? SELF : findPeerByPubkey(state.pubkey);
  if (!peerId) return;
  const rows = state.elements.log.querySelectorAll(".cb-talk-msg-other[data-msg-id]");
  const msgIds = [];
  for (const r of rows) {
    if (r.dataset.readSent === "1") continue;
    msgIds.push(r.dataset.msgId);
    r.dataset.readSent = "1";
  }
  if (msgIds.length === 0) return;
  const payload = { msgIds, ts: Date.now() };
  const sig = await sign(payload, id.signingPrivateKey);
  const actions = getLobbyActions();
  await actions.sendRead({ ...payload, sig }, peerId);
}

// Called from index.js when a remote `im` arrives + verifies.
export async function onIncoming({ pubkey, screenName, msgId, body, ts }) {
  const sc = scope(pubkey);
  // Don't clobber an existing row at the same (scope, ts) — happens when you
  // message yourself, since the looped-back copy carries the original send
  // ts. Nudge to the next free slot so the sent + received bubbles both
  // persist.
  let storeTs = ts;
  while (await getMessage(sc, storeTs)) storeTs += 1;
  await addMessage(sc, storeTs, {
    msgId,
    direction: "in",
    fromPubkey: pubkey,
    body,
  });
  await messageDing();
  // Pop the window if it doesn't exist yet, but don't steal
  // keyboard focus from whatever the user is doing.
  let state = windows.get(pubkey);
  if (!state) {
    // Pop the window in the background — visible but NOT brought to
    // front — so it doesn't steal focus from whatever the user is
    // doing. The pulsing taskbar button (requestAttention below) is
    // the active signal; the window just being there is the passive
    // one.
    state = await openFor(pubkey, { focusInput: false, bringToFront: false });
    // History (including this new message we just persisted) already
    // loaded; no need to append.
    requestAttention(state.win);
    return;
  }
  // A real message from this buddy supersedes any active typing
  // indicator immediately — no point in showing "X is typing…" once
  // their message has landed.
  hideTyping(state);
  const row = rowFor(null, false, screenName || state.screenName, body, storeTs, msgId, state);
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
  if (state.win.classList.contains("active") && !state.win.classList.contains("minimized")) {
    emitReadReceipts(state);
  } else {
    // Window isn't focused — pulse the taskbar button until the user
    // brings the conversation forward. Presence-change rows don't go
    // through this path, so status flips stay silent.
    requestAttention(state.win);
  }
}

export async function onAck(pubkey, msgId) {
  const sc = scope(pubkey);
  // Find the matching message in storage by msgId — we keyed by ts so scan recent.
  const msgs = await messagesFor(sc, { limit: 50 });
  // Match the outgoing copy specifically — a self round-trip stores both an
  // 'out' and an 'in' row sharing one msgId; the receipt belongs to 'out'.
  const m = msgs.find((x) => x.msgId === msgId && x.direction === "out");
  if (!m) return;
  await updateMessage(sc, m.ts, { state: "delivered" });
  const state = windows.get(pubkey);
  if (state) updateReceipt(state, true, msgId, "delivered");
}

export async function onRead(pubkey, msgIds) {
  const sc = scope(pubkey);
  const msgs = await messagesFor(sc, { limit: 200 });
  for (const mid of msgIds) {
    const m = msgs.find((x) => x.msgId === mid && x.direction === "out");
    if (!m) continue;
    await updateMessage(sc, m.ts, { state: "read" });
    const state = windows.get(pubkey);
    if (state) updateReceipt(state, true, mid, "read");
  }
}

// Hook called whenever roster changes — refresh IM-window status strips
// and append a system message row when status flips.
let unsubPresence = null;
const STATUS_PHRASE = {
  available: "is available",
  away: "has gone away",
  idle: "is idle",
  invisible: "has signed off",
  offline: "has signed off",
};
export function startWatchingPresence() {
  if (unsubPresence) return;
  unsubPresence = busOn(TOPIC_PRESENCE_CHANGED, () => {
    for (const [pubkey, state] of windows) {
      const peerId = findPeerByPubkey(pubkey);
      const rec = peerId ? getRecord(peerId) : null;
      const next = rec ? rec.status : "offline";
      const prev = state.lastStatus;
      if (rec && rec.screenName && rec.screenName !== state.screenName) {
        state.screenName = rec.screenName;
        renameWindow(state.win, rec.screenName);
      }
      if (prev !== undefined && prev !== next) {
        const phrase = STATUS_PHRASE[next] || "is now " + next;
        appendSystemRow(state, `${state.screenName} ${phrase}.`);
      }
      state.lastStatus = next;
    }
  });
}

// Update the window's title so a rename propagates to both the taskbar
// (via window-manager's mutation observer) and the visible chrome.
// setTitle stores the name in natural case (CSS uppercases .cb-title for
// the chrome) and reflows the rendered title-bar label.
function renameWindow(win, screenName) {
  win.setTitle(screenName);
}

function appendSystemRow(state, text) {
  const row = document.createElement("div");
  row.className = state.css ? state.css(MSG_SYSTEM_STYLE) : "";
  row.textContent = text;
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
}
export function stopWatchingPresence() {
  if (unsubPresence) {
    unsubPresence();
    unsubPresence = null;
  }
}

export function closeAll() {
  for (const [, s] of windows) {
    try {
      hideWindowGroup(s.win);
    } catch {}
    s.win.remove();
  }
  windows.clear();
}

export function listOpen() {
  return [...windows.keys()];
}
