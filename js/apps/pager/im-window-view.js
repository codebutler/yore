// 1:1 IM window. One per active conversation, keyed by buddy pubkey.
// Renders incoming/outgoing messages with receipt state, smiley-replaced
// inline text, typing indicator, and per-message formatting toolbar.

import { mountWindow, setWindowIcon } from "../../app-mount.js";
import {
  showWindowGroup,
  hideWindowGroup,
  requestAttention,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
import { current as currentIdentity } from "../../identity.js";
import { getLobbyActions, sign, newMsgId } from "../../pager/net.js";
import { findPeerByPubkey, getRecord, TOPIC_PRESENCE_CHANGED } from "../../pager/presence.js";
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
import { messageDing } from "../../pager/sounds.js";
import { identiconSvg } from "../../identicon.js";
import { wireComposer } from "./composer.js";
import * as buddyList from "./buddy-list-view.js";
// Shared per-window stylesheet, adopted into each IM window's shadow root.
import { styleSheet } from "./index.js";

const windows = new Map(); // pubkey -> { win, elements, ui state }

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
  const cls =
    state === "read"
      ? "px-check-double"
      : state === "delivered"
        ? "px-check"
        : state === "pending"
          ? "px-clock"
          : "px-more-h";
  ic.className = "px-icon " + cls;
  return ic;
}

async function buildBody() {
  return loadTemplate("js/apps/pager/template.html", "tpl-pager-im");
}

// `root` is the window's shadow content root (captured in openFor's setup).
// All body queries go through it — the window element only owns the
// light-DOM chrome now.
function captureElements(root) {
  return {
    log: root.querySelector(".cb-pager-im-log"),
    typing: root.querySelector(".cb-pager-im-typing"),
    text: root.querySelector(".cb-pager-im-textarea"),
    send: root.querySelector(".cb-pager-im-send"),
    warnBtn: root.querySelector(".cb-pager-im-warn"),
    blockBtn: root.querySelector(".cb-pager-im-block"),
    addBuddyBtn: root.querySelector(".cb-pager-im-addbuddy"),
    infoBtn: root.querySelector(".cb-pager-im-getinfo"),
    avatar: root.querySelector(".cb-pager-im-avatar"),
    avatarImg: root.querySelector(".cb-pager-im-avatar-img"),
    smileyBtn: root.querySelector(".cb-pager-smiley-btn"),
    fmtBold: root.querySelector('[data-fmt="bold"]'),
    fmtItalic: root.querySelector('[data-fmt="italic"]'),
    fmtUnderline: root.querySelector('[data-fmt="underline"]'),
    color: root.querySelector(".cb-pager-tool-color input"),
  };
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

function rowFor(state, fromSelf, screenName, body, ts, msgId) {
  const row = document.createElement("div");
  row.className = "cb-pager-msg " + (fromSelf ? "cb-pager-msg-self" : "cb-pager-msg-other");
  if (msgId) row.dataset.msgId = msgId;
  row.title = new Date(ts).toLocaleString();
  const who = document.createElement("span");
  who.className = "cb-pager-msg-who";
  who.textContent = screenName + ":";
  row.appendChild(who);
  row.appendChild(document.createTextNode(" "));
  row.appendChild(renderText(body));
  if (fromSelf) {
    const receipt = document.createElement("span");
    receipt.className = "cb-pager-msg-receipt";
    receipt.dataset.state = state || "sending";
    receipt.appendChild(receiptIcon(state));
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
    const row = rowFor(m.state, fromSelf, screenName, m.body, m.ts, m.msgId);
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
  state.elements.log.appendChild(rowFor(initialState, true, id.screenName, body, ts, msgId));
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
    console.warn("[Pager] im send failed", e);
  }
}

function setReceiptTooltip(state, msgId, text) {
  const r = state?.elements?.log?.querySelector(
    `.cb-pager-msg[data-msg-id="${msgId}"] .cb-pager-msg-receipt`,
  );
  if (r) r.title = text;
}

function setStuckSendHint(state, msgId) {
  setTimeout(() => {
    const r = state?.elements?.log?.querySelector(
      `.cb-pager-msg[data-msg-id="${msgId}"] .cb-pager-msg-receipt`,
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
  console.log("[Pager] flushing", stuck.length, "pending message(s) to", pubkey.slice(0, 12));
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
    `.cb-pager-msg[data-msg-id="${msgId}"] .cb-pager-msg-receipt`,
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
    console.warn("[Pager] typing send failed", e);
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
// unblock is a separate action (the Block button next to it).
async function refreshBuddyButton(state) {
  const btn = state.elements.addBuddyBtn;
  if (!btn) return;
  const existing = await getBuddy(state.pubkey);
  const isBuddy = !!(existing && !existing.blocked);
  const icon = btn.querySelector(".px-icon");
  const label = btn.querySelector("span:not(.px-icon)");
  if (icon) {
    icon.classList.toggle("px-user-plus", !isBuddy);
    icon.classList.toggle("px-user-x", isBuddy);
  }
  if (label) label.textContent = isBuddy ? "Remove Contact" : "Add Contact";
  btn.title = isBuddy ? "Remove from contact list" : "Add to contact list";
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

export async function openFor(pubkey, { focusInput = true, bringToFront = true } = {}) {
  let state = windows.get(pubkey);
  if (state) {
    showWindowGroup(state.win, { bringToFront });
    if (focusInput && bringToFront) state.root.querySelector(".cb-pager-im-textarea")?.focus();
    return state;
  }
  const record = getRecord(findPeerByPubkey(pubkey));
  const screenName = record?.screenName || "(unknown)";
  // Capture the shadow content root in setup; all body queries route
  // through it (the window element only owns the light-DOM chrome).
  let root = null;
  const win = await mountWindow({
    app: "pager",
    title: screenName,
    minimized: true,
    noMaximize: true,
    // Floor is the content's natural min size — cb-window measures
    // the body at `min-content` on resize start, so we don't have to
    // hand-pick pixels that track with content changes.
    minWidth: "content",
    minHeight: "content",
    isolated: true,
    styles: [styleSheet],
    body: buildBody,
    setup: (_win, contentRoot) => {
      root = contentRoot;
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
  const elements = captureElements(root);
  state = {
    win,
    root,
    elements,
    pubkey,
    screenName,
    lastStatus: record?.status || "offline",
    fmt: { bold: false, italic: false, underline: false, color: "#000000" },
    onWarn: imCallbacks.onWarn,
    onBlock: imCallbacks.onBlock,
    onGetInfo: imCallbacks.onGetInfo,
  };
  windows.set(pubkey, state);
  elements.avatar.title = screenName;
  // The identicon doubles as the window/taskbar icon. The body avatar
  // gets the 44px URL; the title-bar/task-button icon goes through
  // setWindowIcon() so task-buttons.js picks it up.
  identiconSvg(pubkey, 44).then((svg) => {
    const url = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    elements.avatarImg.src = url;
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
  if (focusInput && bringToFront) setTimeout(() => elements.text.focus(), 80);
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
  const rows = state.elements.log.querySelectorAll(".cb-pager-msg-other[data-msg-id]");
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
  const row = rowFor(null, false, screenName || state.screenName, body, storeTs, msgId);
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
  row.className = "cb-pager-msg-system";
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
