// Chat-room window. Two-column layout: message log + input on the left,
// live member list on the right. Topic in the header. Right-click member
// for IM / Get Info / Kick (owner-only).

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup, onBeforeMinimize } from '../../dock.js';
import { loadTemplate } from '../../template-loader.js';
import { current as currentIdentity } from './identity.js';
import { messagesFor } from './storage.js';
import {
  joinRoom, leaveRoom, onRoomEvent, roomMembers, roomTopic, roomMeta,
  sendChatMessage, setTopic, kickFromRoom, isOwnerOrOpOf,
} from './rooms.js';
import { smileyize } from './smileys.js';
import { identiconImg } from './identicon.js';
import { wireComposer } from './composer.js';

const windows = new Map(); // slug -> { win, elements, unsub, slug }
let onOpenIm = null;
let onOpenGetInfo = null;
let onSendInvite = null;

// Closing the window's X — there's no dock icon for room windows, so the
// default minimize behavior hides it. We override: closing a room window
// means leaving the room (Trystero leave, presence goodbye, drop from
// our lobby presence's rooms[]). Matches the classic "closing the chat window
// leaves the chat" behavior.
onBeforeMinimize((win) => {
  const slug = win?.dataset?.roomSlug;
  if (!slug) return;
  if (!windows.has(slug)) return;
  // Defer to next microtask so dock.js's animation isn't disrupted by
  // synchronous DOM removal here.
  Promise.resolve().then(() => closeFor(slug));
});

export function setCallbacks(cbs) {
  if (cbs.onOpenIm) onOpenIm = cbs.onOpenIm;
  if (cbs.onOpenGetInfo) onOpenGetInfo = cbs.onOpenGetInfo;
  if (cbs.onSendInvite) onSendInvite = cbs.onSendInvite;
}

function captureElements(win) {
  return {
    title:   win.querySelector('.cb-talk-room-title'),
    topic:   win.querySelector('.cb-talk-room-topic'),
    log:     win.querySelector('.cb-talk-room-log'),
    members: win.querySelector('.cb-talk-room-members-list'),
    text:    win.querySelector('.cb-talk-room-textarea'),
    send:    win.querySelector('.cb-talk-room-send'),
    topicBtn: win.querySelector('.cb-talk-room-topic-btn'),
    fmtBold: win.querySelector('[data-fmt="bold"]'),
    fmtItalic: win.querySelector('[data-fmt="italic"]'),
    fmtUnderline: win.querySelector('[data-fmt="underline"]'),
    color: win.querySelector('.cb-talk-tool-color input'),
    smileyBtn: win.querySelector('.cb-talk-smiley-btn'),
  };
}

function appendSystem(state, text) {
  const row = document.createElement('div');
  row.className = 'cb-talk-msg-system';
  row.textContent = text;
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
}

function appendLine(state, { fromPubkey, screenName, body, ts, fromSelf }) {
  const row = document.createElement('div');
  row.className = 'cb-talk-room-msg ' + (fromSelf ? 'cb-talk-msg-self' : 'cb-talk-msg-other');
  if (fromPubkey) {
    const avatar = identiconImg(fromPubkey, 16, screenName || '');
    avatar.classList.add('cb-talk-msg-avatar');
    row.appendChild(avatar);
  }
  const who = document.createElement('span');
  who.className = 'cb-talk-msg-who';
  who.textContent = (screenName || '(unknown)') + ':';
  if (fromPubkey) who.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openMemberMenu(state, e.clientX, e.clientY, fromPubkey, screenName);
  });
  row.appendChild(who);
  const tx = document.createElement('span');
  tx.appendChild(smileyize(body.text || ''));
  if (body.style) {
    if (body.style.bold) tx.style.fontWeight = 'bold';
    if (body.style.italic) tx.style.fontStyle = 'italic';
    if (body.style.underline) tx.style.textDecoration = 'underline';
    if (body.style.color) tx.style.color = body.style.color;
  }
  row.appendChild(tx);
  const tsEl = document.createElement('span');
  tsEl.className = 'cb-talk-msg-ts';
  tsEl.textContent = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  row.appendChild(tsEl);
  state.elements.log.appendChild(row);
  state.elements.log.scrollTop = state.elements.log.scrollHeight;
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
    const li = document.createElement('li');
    li.className = 'cb-talk-room-member';
    li.dataset.pubkey = m.pubkey;
    const icon = identiconImg(m.pubkey, 16, m.screenName || '');
    li.appendChild(icon);
    const name = document.createElement('span');
    name.className = 'cb-talk-member-name';
    name.textContent = m.screenName || '(unknown)';
    li.appendChild(name);
    if (isOwnerOrOpOf(state.slug, m.pubkey)) {
      const op = document.createElement('span');
      op.className = 'cb-talk-op-badge px-icon px-shield';
      op.title = 'Owner/Op';
      li.appendChild(op);
    }
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMemberMenu(state, e.clientX, e.clientY, m.pubkey, m.screenName);
    });
    li.addEventListener('dblclick', () => {
      if (m.pubkey === currentIdentity().signingPubkey) return;
      onOpenIm && onOpenIm(m.pubkey);
    });
    list.appendChild(li);
  }
}

function renderTopicAndTitle(state) {
  state.elements.title.textContent = state.slug.startsWith('#') ? state.slug : '#' + state.slug;
  const topic = roomTopic(state.slug);
  state.elements.topic.textContent = topic ? '"' + topic + '"' : '';
}

let activeMenu = null;
function openMemberMenu(state, x, y, pubkey, screenName) {
  closeMenu();
  const id = currentIdentity();
  const isSelf = pubkey === id.signingPubkey;
  const canKick = !isSelf && isOwnerOrOpOf(state.slug, id.signingPubkey);
  const menu = document.createElement('div');
  menu.className = 'cb-talk-context-menu';
  const items = [];
  if (!isSelf) items.push({ label: 'Send IM', action: () => onOpenIm && onOpenIm(pubkey) });
  items.push({ label: 'Get Info', action: () => onOpenGetInfo && onOpenGetInfo(pubkey) });
  if (!isSelf) items.push({ label: 'Send Chat Invitation', action: () => onSendInvite && onSendInvite(pubkey) });
  if (canKick) items.push({ label: 'Kick from room', action: () => kickFromRoom(state.slug, pubkey) });
  for (const it of items) {
    const el = document.createElement('div');
    el.className = 'cb-talk-context-item';
    el.textContent = it.label;
    el.addEventListener('click', () => { closeMenu(); it.action(); });
    menu.appendChild(el);
  }
  Object.assign(menu.style, { left: x + 'px', top: y + 'px' });
  document.body.appendChild(menu);
  activeMenu = menu;
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
}
function closeMenu() {
  if (activeMenu) { activeMenu.remove(); activeMenu = null; }
}

async function loadHistory(state) {
  const sc = 'room:' + state.slug;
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
  state.composer = wireComposer(state.elements, {
    onSend: () => doSend(state),
  });
  state.elements.send.addEventListener('click', () => doSend(state));
  state.elements.topicBtn.addEventListener('click', async () => {
    const id = currentIdentity();
    if (!isOwnerOrOpOf(state.slug, id.signingPubkey)) {
      alert('Only the room owner or an op can set the topic.');
      return;
    }
    const current = roomTopic(state.slug) || '';
    const next = prompt('Set room topic:', current);
    if (next !== null) await setTopic(state.slug, next);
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

export async function openFor(slug, password = null) {
  if (windows.has(slug)) {
    const s = windows.get(slug);
    showWindowGroup(s.win);
    return s;
  }
  const win = await mountApp({
    title: slug.startsWith('#') ? slug : '#' + slug,
    minimized: true,
    body: () => loadTemplate('templates/chat.html', 'tpl-talk-room'),
  });
  win.style.width = '600px';
  win.style.height = '420px';
  // Tag the window so the global onBeforeMinimize hook can identify it
  // and translate close → leaveRoom.
  win.dataset.roomSlug = slug;
  const elements = captureElements(win);
  const state = { win, elements, slug, unsub: null };
  windows.set(slug, state);
  attachHandlers(state);
  await joinRoom(slug, password);
  state.unsub = onRoomEvent(slug, (event, data) => {
    if (event === 'message') {
      appendLine(state, { ...data, fromSelf: data.fromSelf || data.fromPubkey === currentIdentity().signingPubkey });
    } else if (event === 'system') {
      const text = data.kind === 'joined'
        ? `${data.screenName || 'Someone'} has entered the room.`
        : data.kind === 'left'
        ? `${data.screenName || 'Someone'} has left the room.`
        : '';
      if (text) appendSystem(state, text);
      renderMembers(state);
    } else if (event === 'members' || event === 'meta' || event === 'kick') {
      renderMembers(state);
      renderTopicAndTitle(state);
    } else if (event === 'topic') {
      renderTopicAndTitle(state);
    } else if (event === 'history-loaded') {
      loadHistory(state);
    } else if (event === 'kicked-self') {
      alert("You've been kicked from " + state.slug + '.');
      closeFor(state.slug);
    }
  });
  await loadHistory(state);
  renderMembers(state);
  renderTopicAndTitle(state);
  showWindowGroup(win);
  setTimeout(() => elements.text.focus(), 80);
  return state;
}

export async function closeFor(slug) {
  const state = windows.get(slug);
  if (!state) return;
  state.unsub && state.unsub();
  windows.delete(slug);
  await leaveRoom(slug);
  hideWindowGroup(state.win);
  state.win.remove();
}

export function closeAll() {
  for (const slug of [...windows.keys()]) closeFor(slug);
}

export function listOpen() { return [...windows.keys()]; }
