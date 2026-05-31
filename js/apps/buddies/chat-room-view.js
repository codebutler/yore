// Chat-room window. Two-column layout: message log + input on the left,
// live member list on the right. Topic in the header. Right-click member
// for IM / Get Info / Kick (owner-only).
//
// Real pc-ui port: declarative tree of intent-shaped widgets (Box for
// the two-column shell + head row + main / members panels + toolbar,
// Label for the "In Room" panel header, Icon for the format-toolbar
// and members-button glyphs, Img for the smiley sprite, Button for
// the Set Topic / Send / member-close actions, TextArea for the
// composer, Color for the color picker). The member list itself is
// imperative (rebuilt on every event by renderMembers) so the
// container that holds the <li> rows is a Box captured via ref —
// list semantics aren't part of the UI intent at the catalog level.
//
// The message log + member list stay imperative — the rows are
// volume-heavy DOM (avatars, who/text spans, mentions / typing /
// system rows) and the member list is rebuilt on every event by
// renderMembers; both elements are captured via ref so the helper
// functions keep their elements.* shape. Per-window state in the
// closure-captured Map entry (same pattern as IM windows).

import { Box, Label, Icon, Img, Button, TextArea, Color } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import {
  showWindowGroup,
  hideWindowGroup,
  TOPIC_BEFORE_CLOSE,
  requestAttention,
} from "../../window-actions.js";
import { alertDialog, promptDialog } from "../../dialog.js";
import { isMobile } from "../../mobile.js";
import { on as busOn } from "../../bus.js";
import { current as currentIdentity } from "../../identity.js";
import { messagesFor } from "./storage.js";
import {
  joinRoom,
  leaveRoom,
  onRoomEvent,
  roomMembers,
  roomTopic,
  sendChatMessage,
  setTopic,
  kickFromRoom,
  isOwnerOrOpOf,
} from "./rooms.js";
import { smileyize } from "./smileys.js";
import { identiconImg } from "./identicon.js";
import { wireComposer } from "./composer.js";
import { openPopover, closePopover } from "./popover.js";
import { renderMentions, containsMentionOf, getMentionContext, commitMention } from "./mentions.js";
// Shared per-window stylesheet, adopted into each room window's shadow root.
import { styleSheet } from "./index.js";

const windows = new Map(); // slug -> { win, elements, unsub, slug }
let onOpenIm = null;
let onOpenGetInfo = null;
let onSendInvite = null;

// Closing the window's X means leaving the room (Trystero leave, presence
// goodbye, drop from our lobby presence's rooms[]). Matches the classic
// "closing the chat window leaves the chat" behavior. Minimize keeps the
// user in the room — they just hid the window.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  const slug = win?.dataset?.roomSlug;
  if (!slug) return;
  if (!windows.has(slug)) return;
  // Defer to next microtask so the fade isn't disrupted by synchronous
  // DOM removal here.
  Promise.resolve().then(() => closeFor(slug));
});

export function setCallbacks(cbs) {
  if (cbs.onOpenIm) onOpenIm = cbs.onOpenIm;
  if (cbs.onOpenGetInfo) onOpenGetInfo = cbs.onOpenGetInfo;
  if (cbs.onSendInvite) onSendInvite = cbs.onSendInvite;
}

function appendSystem(state, text) {
  const row = document.createElement("div");
  row.className = "cb-talk-msg-system";
  row.textContent = text;
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
}

function appendLine(state, { fromPubkey, screenName, body, ts, fromSelf }) {
  const row = document.createElement("div");
  row.className = "cb-talk-room-msg " + (fromSelf ? "cb-talk-msg-self" : "cb-talk-msg-other");
  const mySelf = currentIdentity().screenName;
  // Tag the whole row when someone else @-mentions me — used by CSS to
  // give the message a subtle highlight band so I can spot it scrolling.
  const mentionsMe = !fromSelf && containsMentionOf(body.text, mySelf);
  if (mentionsMe) row.classList.add("cb-talk-msg-mentions-self");
  if (fromPubkey) {
    const avatar = identiconImg(fromPubkey, 16, screenName || "");
    avatar.classList.add("cb-talk-msg-avatar");
    row.appendChild(avatar);
  }
  const who = document.createElement("span");
  who.className = "cb-talk-msg-who";
  who.textContent = (screenName || "(unknown)") + ":";
  if (fromPubkey)
    who.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openMemberMenu(state, e.clientX, e.clientY, fromPubkey, screenName);
    });
  row.appendChild(who);
  const tx = document.createElement("span");
  tx.appendChild(
    renderMentions(body.text || "", {
      selfScreenName: mySelf,
      inner: (s) => smileyize(s),
    }),
  );
  if (body.style) {
    if (body.style.bold) tx.style.fontWeight = "bold";
    if (body.style.italic) tx.style.fontStyle = "italic";
    if (body.style.underline) tx.style.textDecoration = "underline";
    if (body.style.color) tx.style.color = body.style.color;
  }
  row.appendChild(tx);
  const tsEl = document.createElement("span");
  tsEl.className = "cb-talk-msg-ts";
  tsEl.textContent = new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  row.appendChild(tsEl);
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
  // Surface attention if I was @-mentioned and the window isn't focused.
  // requestAttention is a no-op if the window is already active + visible.
  if (mentionsMe) requestAttention(state.win);
}

function renderMembers(state) {
  const list = state.elements.members;
  list.replaceChildren();
  const members = roomMembers(state.slug);
  // De-duplicate by pubkey (multiple peer-ids per same user). Always
  // include self, even if our own presence broadcast hasn't arrived back
  // to us via the action subscription.
  const byPubkey = new Map();
  const me = currentIdentity();
  byPubkey.set(me.signingPubkey, { pubkey: me.signingPubkey, screenName: me.screenName });
  for (const m of members) byPubkey.set(m.pubkey, m);
  for (const m of byPubkey.values()) {
    const li = document.createElement("li");
    li.className = "cb-talk-room-member";
    li.dataset.pubkey = m.pubkey;
    const icon = identiconImg(m.pubkey, 16, m.screenName || "");
    li.appendChild(icon);
    const name = document.createElement("span");
    name.className = "cb-talk-member-name";
    name.textContent = m.screenName || "(unknown)";
    li.appendChild(name);
    if (isOwnerOrOpOf(state.slug, m.pubkey)) {
      const op = document.createElement("span");
      op.className = "cb-talk-op-badge px-icon px-shield";
      op.title = "Owner/Op";
      li.appendChild(op);
    }
    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openMemberMenu(state, e.clientX, e.clientY, m.pubkey, m.screenName);
    });
    li.addEventListener("dblclick", () => {
      if (m.pubkey === currentIdentity().signingPubkey) return;
      if (onOpenIm) onOpenIm(m.pubkey);
    });
    list.appendChild(li);
  }
}

function renderTopic(state) {
  const topic = roomTopic(state.slug);
  state.elements.topic.textContent = topic ? '"' + topic + '"' : "";
}

function openMemberMenu(state, x, y, pubkey, _screenName) {
  const id = currentIdentity();
  const isSelf = pubkey === id.signingPubkey;
  const canKick = !isSelf && isOwnerOrOpOf(state.slug, id.signingPubkey);
  const items = [];
  // Send IM is allowed to self — a self-IM round-trips through the loopback
  // (you see it sent and received).
  items.push({ label: "Send IM", action: () => onOpenIm && onOpenIm(pubkey) });
  items.push({ label: "Get Info", action: () => onOpenGetInfo && onOpenGetInfo(pubkey) });
  if (!isSelf)
    items.push({
      label: "Send Chat Invitation",
      action: () => onSendInvite && onSendInvite(pubkey),
    });
  if (canKick)
    items.push({ label: "Kick from room", action: () => kickFromRoom(state.slug, pubkey) });
  const content = document.createElement("div");
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "cb-talk-context-item";
    el.textContent = it.label;
    el.addEventListener("click", () => {
      closePopover();
      it.action();
    });
    content.appendChild(el);
  }
  openPopover({ content, at: { x, y }, className: "cb-talk-context-menu" });
}

async function loadHistory(state) {
  const sc = "room:" + state.slug;
  const msgs = await messagesFor(sc, { limit: 200 });
  state.elements.log.replaceChildren();
  const myPub = currentIdentity().signingPubkey;
  for (const m of msgs) {
    appendLine(state, {
      fromPubkey: m.fromPubkey,
      screenName: m.screenName,
      body: m.body,
      ts: m.ts,
      fromSelf: m.fromPubkey === myPub,
    });
  }
}

function attachHandlers(state) {
  // Wire @-mention autocomplete BEFORE wireComposer so our keydown
  // handler is registered first and can intercept Enter/Tab/Arrows
  // while the autocomplete popover is open (composer's Enter-to-send
  // listener would otherwise win).
  wireMentionAutocomplete(state);
  state.composer = wireComposer(state.elements, {
    onSend: () => doSend(state),
  });
  state.elements.send.addEventListener("click", () => doSend(state));
  state.elements.topicBtn.addEventListener("click", async () => {
    const id = currentIdentity();
    if (!isOwnerOrOpOf(state.slug, id.signingPubkey)) {
      await alertDialog("Only the room owner or an op can set the topic.");
      return;
    }
    const current = roomTopic(state.slug) || "";
    const next = await promptDialog("Set room topic:", {
      title: "Topic",
      defaultValue: current,
      trim: false,
    });
    if (next !== null) await setTopic(state.slug, next);
  });
  // Mobile-only Members drawer toggle. The button is hidden on desktop
  // via CSS; the open class flips the side panel into a slide-in overlay.
  const { membersBtn, membersClose, root } = state.elements;
  if (membersBtn && root) {
    membersBtn.addEventListener("click", () => {
      root.classList.toggle("cb-show-members");
    });
  }
  if (membersClose && root) {
    membersClose.addEventListener("click", () => {
      root.classList.remove("cb-show-members");
    });
  }
}

// Pop up a member-name autocomplete when the user types `@` and is
// still composing the name. Closes when they leave mention context
// (whitespace, punctuation, backspace past the `@`). Arrow keys
// navigate, Enter/Tab commit, Escape dismisses.
function wireMentionAutocomplete(state) {
  const textarea = state.elements.text;
  if (!textarea) return;

  // Local closure state. `menu` is null when no popover is open.
  let menu = null; // { close, list, items, ctxStart }
  let activeIndex = 0;
  let candidates = []; // [{ pubkey, screenName }]

  function memberList() {
    const me = currentIdentity();
    const out = [];
    const seen = new Set();
    // Include me first so I can self-mention if needed (some apps hide
    // self — we leave it visible; cheap to filter out later).
    out.push({ pubkey: me.signingPubkey, screenName: me.screenName });
    seen.add(me.signingPubkey);
    for (const m of roomMembers(state.slug)) {
      if (!m.pubkey || seen.has(m.pubkey)) continue;
      seen.add(m.pubkey);
      out.push({ pubkey: m.pubkey, screenName: m.screenName });
    }
    return out;
  }

  function filterCandidates(query) {
    const q = (query || "").toLowerCase();
    const all = memberList();
    if (!q) return all.slice(0, 8);
    return all.filter((m) => (m.screenName || "").toLowerCase().startsWith(q)).slice(0, 8);
  }

  function renderList() {
    if (!menu) return;
    menu.list.replaceChildren();
    menu.items = [];
    candidates.forEach((c, i) => {
      const li = document.createElement("li");
      li.className = "cb-talk-mention-item" + (i === activeIndex ? " active" : "");
      const avatar = identiconImg(c.pubkey, 16, c.screenName || "");
      li.appendChild(avatar);
      const name = document.createElement("span");
      name.textContent = c.screenName || "(unknown)";
      li.appendChild(name);
      li.addEventListener("mousedown", (e) => {
        // Prevent textarea blur (which would race the close handler).
        e.preventDefault();
        pickCandidate(i);
      });
      menu.list.appendChild(li);
      menu.items.push(li);
    });
  }

  function ensureOpen(ctxStart) {
    if (menu) {
      menu.ctxStart = ctxStart;
      renderList();
      return;
    }
    const list = document.createElement("ul");
    list.className = "cb-talk-mention-menu";
    const handle = openPopover({
      content: list,
      anchor: textarea,
      placement: "above",
      className: "cb-talk-mention-popover",
      onDismiss: () => {
        menu = null;
      },
    });
    menu = { close: handle.close, list, items: [], ctxStart };
    renderList();
  }

  function pickCandidate(i) {
    const c = candidates[i];
    if (!c || !menu) return;
    const start = menu.ctxStart;
    menu.close();
    menu = null;
    commitMention(textarea, start, c.screenName);
  }

  function refresh() {
    const ctx = getMentionContext(textarea);
    if (!ctx) {
      if (menu) {
        menu.close();
        menu = null;
      }
      return;
    }
    candidates = filterCandidates(ctx.query);
    if (!candidates.length) {
      if (menu) {
        menu.close();
        menu = null;
      }
      return;
    }
    if (activeIndex >= candidates.length) activeIndex = 0;
    ensureOpen(ctx.start);
  }

  textarea.addEventListener("input", () => {
    activeIndex = 0;
    refresh();
  });
  // Caret may move via click/arrow without `input` firing — re-check.
  textarea.addEventListener("keyup", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End")
      refresh();
  });
  textarea.addEventListener("blur", () => {
    if (menu) {
      menu.close();
      menu = null;
    }
  });

  // Capture-phase keydown so we run before composer's Enter handler.
  textarea.addEventListener("keydown", (e) => {
    if (!menu) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeIndex = (activeIndex + 1) % candidates.length;
      renderList();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
      renderList();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopImmediatePropagation();
      pickCandidate(activeIndex);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      menu.close();
      menu = null;
    }
  });
}

async function doSend(state) {
  const text = state.elements.text.value.trim();
  if (!text) return;
  const style = state.composer.bodyStyle();
  // sendChatMessage expects a flat fmt object — translate back from
  // body.style (the composer's outgoing shape).
  const flatFmt = style ? { ...style } : {};
  state.composer.clear();
  await sendChatMessage(state.slug, text, flatFmt);
}

// Declarative room-window body. `els` is the per-window imperative-refs
// bag; ref callbacks below populate it during the synchronous render.
// The member list (members panel's inner Box, captured via ref) is
// rebuilt imperatively by renderMembers — list-of-rows semantics
// aren't part of the catalog's UI intent, so a Box holds the <li>-
// equivalent row Boxes that renderMembers appends.
function RoomBody({ els }) {
  return Box(
    {
      className: "cb-talk-room",
      ref: (el) => (els.root = el),
    },
    Box(
      { className: "cb-talk-room-head" },
      Box({
        className: "cb-talk-room-topic",
        ref: (el) => (els.topic = el),
      }),
      Button(
        {
          className: "cb-talk-tool cb-talk-room-members-btn",
          title: "Members",
          ariaLabel: "Show members",
          ref: (el) => (els.membersBtn = el),
        },
        Icon({ name: "px-users" }),
      ),
      Button({
        className: "cb-talk-tool cb-talk-room-topic-btn",
        title: "Set Topic",
        ref: (el) => (els.topicBtn = el),
        label: "Topic",
      }),
    ),
    Box(
      { className: "cb-talk-room-body" },
      Box(
        { className: "cb-talk-room-main" },
        Box({
          className: "cb-talk-room-log cb-selectable",
          ref: (el) => (els.log = el),
        }),
        Box(
          { className: "cb-talk-room-toolbar" },
          Button(
            {
              className: "cb-talk-tool",
              "data-fmt": "bold",
              title: "Bold",
              ariaLabel: "Bold",
              ref: (el) => (els.fmtBold = el),
            },
            // Format glyphs live in hackernoon/solid/ (matches the
            // .px-bold-solid mapping in css/icons.css).
            Icon({ name: "hackernoon/solid:bold-solid" }),
          ),
          Button(
            {
              className: "cb-talk-tool",
              "data-fmt": "italic",
              title: "Italic",
              ariaLabel: "Italic",
              ref: (el) => (els.fmtItalic = el),
            },
            Icon({ name: "hackernoon/solid:italics-solid" }),
          ),
          Button(
            {
              className: "cb-talk-tool",
              "data-fmt": "underline",
              title: "Underline",
              ariaLabel: "Underline",
              ref: (el) => (els.fmtUnderline = el),
            },
            Icon({ name: "hackernoon/solid:underline-solid" }),
          ),
          // Color-picker slot — bare Box (was FieldLabel; no caption
          // to associate, just the toolbar position).
          Box(
            { className: "cb-talk-tool cb-talk-tool-color", title: "Color" },
            Color({
              value: "#000000",
              ref: (el) => (els.color = el),
            }),
          ),
          Button(
            {
              className: "cb-talk-tool cb-talk-smiley-btn",
              title: "Insert emoji",
              ariaLabel: "Insert emoji",
              "aria-haspopup": "true",
              "aria-expanded": "false",
              ref: (el) => (els.smileyBtn = el),
            },
            Img({
              className: "cb-talk-smiley-btn-img",
              src: "img/icons/dotto/smiling_face_with_smiling_eyes.svg",
              alt: "",
              width: 16,
              height: 16,
            }),
          ),
        ),
        Box(
          { className: "cb-talk-room-input" },
          TextArea({
            className: "cb-talk-room-textarea",
            rows: 2,
            ref: (el) => (els.text = el),
          }),
          Button({
            className: "cb-talk-button cb-talk-room-send",
            ref: (el) => (els.send = el),
            label: "Send",
          }),
        ),
      ),
      Box(
        {
          className: "cb-talk-room-members",
          ref: (el) => (els.membersPanel = el),
        },
        Box(
          { className: "cb-talk-room-members-head" },
          Label({ text: "In Room" }),
          Button(
            {
              className: "cb-talk-room-members-close",
              title: "Close",
              ariaLabel: "Close member list",
              ref: (el) => (els.membersClose = el),
            },
            Icon({ name: "px-cancel" }),
          ),
        ),
        Box({
          className: "cb-talk-room-members-list",
          ref: (el) => (els.members = el),
        }),
      ),
    ),
  );
}

export async function openFor(slug, password = null) {
  if (windows.has(slug)) {
    const s = windows.get(slug);
    showWindowGroup(s.win);
    return s;
  }
  /** @type {any} */
  const els = {};
  const win = await mountWindow({
    app: "buddies",
    title: slug.startsWith("#") ? slug : "#" + slug,
    minimized: true,
    noMaximize: true,
    // cb-window measures the body's intrinsic min-content size on
    // resize start — no hand-picked pixel floor required.
    minWidth: "content",
    minHeight: "content",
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
        render(() => RoomBody({ els }), root);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  // Desktop opens at a comfortable 600×420; on mobile the auto-maximize
  // from app-mount fills the viewport and we shouldn't clobber it.
  if (!isMobile()) {
    win.style.width = "600px";
    win.style.height = "420px";
  }
  // Tag the window so the global TOPIC_BEFORE_MINIMIZE listener can identify
  // it and translate close → leaveRoom.
  win.dataset.roomSlug = slug;
  const state = { win, elements: els, slug, unsub: null };
  windows.set(slug, state);
  attachHandlers(state);
  await joinRoom(slug, password);
  state.unsub = onRoomEvent(slug, (event, data) => {
    if (event === "message") {
      appendLine(state, {
        ...data,
        fromSelf: data.fromSelf || data.fromPubkey === currentIdentity().signingPubkey,
      });
    } else if (event === "system") {
      const text =
        data.kind === "joined"
          ? `${data.screenName || "Someone"} has entered the room.`
          : data.kind === "left"
            ? `${data.screenName || "Someone"} has left the room.`
            : "";
      if (text) appendSystem(state, text);
      renderMembers(state);
    } else if (event === "members" || event === "meta" || event === "kick") {
      renderMembers(state);
      renderTopic(state);
    } else if (event === "topic") {
      renderTopic(state);
    } else if (event === "history-loaded") {
      loadHistory(state);
    } else if (event === "kicked-self") {
      alertDialog("You've been kicked from " + state.slug + ".");
      closeFor(state.slug);
    }
  });
  await loadHistory(state);
  renderMembers(state);
  renderTopic(state);
  showWindowGroup(win);
  setTimeout(() => els.text?.focus(), 80);
  return state;
}

export async function closeFor(slug) {
  const state = windows.get(slug);
  if (!state) return;
  if (state.unsub) state.unsub();
  windows.delete(slug);
  await leaveRoom(slug);
  hideWindowGroup(state.win);
  state.win.remove();
}

export function closeAll() {
  for (const slug of Array.from(windows.keys())) closeFor(slug);
}

export function listOpen() {
  return [...windows.keys()];
}
