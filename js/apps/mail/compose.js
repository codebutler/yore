// Mail compose window — multi-instance compose sub-window for the Mail
// app. Phase 2 styling port: the body is built imperatively (no
// template.html, no className anywhere) with inline `el.style.*` writes.
// State is plain closure-local — no Solid reactivity here because every
// surface is hand-mutated already (statusEl.textContent, toBtn.dataset
// .value, etc.).

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn, emit as busEmit } from "../../bus.js";
import { removeById, pathFor, move as vfsMove, stat as vfsStat } from "../../vfs/index.js";
import { openContextMenu } from "../../context-menu.js";
import { customDialog } from "../../dialog.js";
import { writeMessage, updateEnvelope, readEnvelope } from "../../mail/store.js";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "../../mail/identity.js";
import { signEnvelope, newMsgId } from "../../mail/protocol.js";
import {
  getKnownPeers,
  registerKnownPeer,
  retryAllPending,
  TOPIC_ROSTER,
  TOPIC_OUTBOX,
} from "../../mail/net.js";
import { applyTextInputStyle } from "./index.js";

const AUTOSAVE_MS = 400;
const composeWindows = new Map(); // sessionId → entry

let counter = 0;

/** @param {{ to?: string, toName?: string, subject?: string, body?: string, draftId?: string }} [opts] */
export async function openCompose({ to, toName, subject, body, draftId } = {}) {
  await loadIdentity();
  if (draftId) {
    for (const entry of composeWindows.values()) {
      if (entry.draftId === draftId) {
        showWindowGroup(entry.win);
        return entry;
      }
    }
  }
  const sessionId = "compose-" + ++counter + "-" + Date.now().toString(36);
  const entry = {
    sessionId,
    win: null,
    draftId: draftId || null,
    msgId: newMsgId(),
    initial: { to: to || "", toName: toName || "", subject: subject || "", body: body || "" },
    saveTimer: null,
    dirty: false,
    sending: false,
    sent: false,
    discarded: false,
    rosterUnsub: null,
  };
  composeWindows.set(sessionId, entry);
  await buildComposeWindow(entry);
  if (draftId) await loadDraftInto(entry, draftId);
  return entry;
}

// Build the compose body imperatively — vanilla DOM with inline styles.
// Captures element refs onto `entry` for later mutation. No template.html
// and no className anywhere — body is self-contained per Phase 2.
function buildComposeBody(entry) {
  const root = document.createElement("div");
  root.style.width = "100%";
  root.style.height = "100%";
  root.style.minWidth = "0";
  root.style.minHeight = "0";
  root.style.boxSizing = "border-box";
  root.style.display = "flex";
  root.style.flexDirection = "column";
  root.style.background = "var(--bg-window)";
  root.style.color = "rgb(var(--c-fg))";
  root.style.fontFamily = "'VT323', monospace";

  // Headers section — "To: [recipient picker]" + "Subject: [field]".
  const headers = document.createElement("div");
  headers.style.flex = "0 0 auto";
  headers.style.padding = "6px 8px";
  headers.style.display = "flex";
  headers.style.flexDirection = "column";
  headers.style.gap = "4px";
  headers.style.borderBottom = "1px solid rgb(var(--c-accent) / 0.3)";

  // ── To: row ──────────────────────────────────────────────────────
  const toRow = document.createElement("div");
  applyComposeRowStyle(toRow);
  const toLbl = document.createElement("span");
  applyComposeLabelStyle(toLbl);
  toLbl.textContent = "To:";

  // Recipient picker — a styled button that opens a context menu of
  // known peers / address-book entries / "Paste pubkey…".
  const toBtn = document.createElement("button");
  toBtn.type = "button";
  toBtn.dataset.value = "";
  applyComposeFieldStyle(toBtn);
  toBtn.style.textAlign = "left";
  toBtn.style.cursor = "var(--cursor-pointer)";
  toBtn.style.display = "flex";
  toBtn.style.alignItems = "center";
  toBtn.style.justifyContent = "space-between";
  toBtn.style.gap = "6px";
  toBtn.addEventListener("mouseenter", () => {
    if (!toBtn.disabled) toBtn.style.background = "rgb(var(--c-accent) / 0.06)";
  });
  toBtn.addEventListener("mouseleave", () => {
    toBtn.style.background = "var(--bg-window)";
  });

  const toLabelEl = document.createElement("span");
  toLabelEl.style.flex = "1 1 auto";
  toLabelEl.style.overflow = "hidden";
  toLabelEl.style.textOverflow = "ellipsis";
  toLabelEl.style.whiteSpace = "nowrap";
  toLabelEl.textContent = "Select recipient…";

  // Caret glyph — inlined mask-image instead of `.px-icon
  // .px-chevron-down` so the compose body owns zero class names. Same
  // pattern css/icons.css uses (currentColor mask via the SVG).
  const caret = document.createElement("span");
  caret.style.display = "inline-block";
  caret.style.width = "1em";
  caret.style.height = "1em";
  caret.style.verticalAlign = "-0.125em";
  caret.style.backgroundColor = "currentColor";
  caret.style.mask = "url(img/icons/pixelarticons/chevron-down.svg) center/contain no-repeat";
  caret.style.webkitMask = "url(img/icons/pixelarticons/chevron-down.svg) center/contain no-repeat";
  caret.style.opacity = "0.6";
  caret.style.flex = "0 0 auto";

  toBtn.appendChild(toLabelEl);
  toBtn.appendChild(caret);
  toRow.appendChild(toLbl);
  toRow.appendChild(toBtn);
  headers.appendChild(toRow);

  // ── Subject: row ─────────────────────────────────────────────────
  const subjRow = document.createElement("label");
  applyComposeRowStyle(subjRow);
  const subjLbl = document.createElement("span");
  applyComposeLabelStyle(subjLbl);
  subjLbl.textContent = "Subject:";

  const subjEl = document.createElement("input");
  subjEl.type = "text";
  applyComposeFieldStyle(subjEl);

  subjRow.appendChild(subjLbl);
  subjRow.appendChild(subjEl);
  headers.appendChild(subjRow);

  root.appendChild(headers);

  // ── Body textarea ────────────────────────────────────────────────
  const bodyEl = document.createElement("textarea");
  bodyEl.spellcheck = false;
  bodyEl.style.flex = "1 1 auto";
  bodyEl.style.minHeight = "0";
  bodyEl.style.width = "100%";
  bodyEl.style.boxSizing = "border-box";
  bodyEl.style.border = "none";
  bodyEl.style.background = "var(--bg-window)";
  bodyEl.style.color = "rgb(var(--c-fg))";
  bodyEl.style.padding = "8px 10px";
  bodyEl.style.fontFamily = "'VT323', monospace";
  bodyEl.style.fontSize = "13px";
  bodyEl.style.lineHeight = "1.45";
  bodyEl.style.resize = "none";
  bodyEl.style.outline = "none";
  root.appendChild(bodyEl);

  // ── Footer actions row ───────────────────────────────────────────
  // Reuses the Toolbar's flex/accent-tint chrome but anchored to the
  // bottom — flip the border to the top edge.
  const actions = document.createElement("div");
  actions.style.flex = "0 0 auto";
  actions.style.display = "flex";
  actions.style.alignItems = "center";
  actions.style.gap = "4px";
  actions.style.padding = "4px 6px";
  actions.style.background = "rgb(var(--c-accent) / 0.04)";
  actions.style.borderTop = "1px solid rgb(var(--c-accent) / 0.3)";
  actions.style.fontSize = "12px";

  const statusEl = document.createElement("span");
  statusEl.style.fontSize = "11px";
  statusEl.style.opacity = "0.65";
  actions.appendChild(statusEl);

  const spacer = document.createElement("span");
  spacer.style.flex = "1 1 auto";
  actions.appendChild(spacer);

  const discardBtn = document.createElement("button");
  discardBtn.type = "button";
  applyComposeButtonStyle(discardBtn);
  discardBtn.textContent = "Discard";
  actions.appendChild(discardBtn);

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  applyComposeButtonStyle(sendBtn);
  sendBtn.textContent = "Send";
  actions.appendChild(sendBtn);

  root.appendChild(actions);

  entry.toBtn = toBtn;
  entry.toLabelEl = toLabelEl;
  entry.subjEl = subjEl;
  entry.bodyEl = bodyEl;
  entry.discardBtn = discardBtn;
  entry.sendBtn = sendBtn;
  entry.statusEl = statusEl;

  return root;
}

// Compose row layout — "<label>  <field>" inline group.
function applyComposeRowStyle(row) {
  row.style.display = "flex";
  row.style.alignItems = "center";
  row.style.gap = "6px";
  row.style.fontSize = "12px";
}

// Compose label cell — fixed-width right-aligned prompt.
function applyComposeLabelStyle(lbl) {
  lbl.style.width = "60px";
  lbl.style.textAlign = "right";
}

// Compose field — text-input shape used by both the To-button and the
// Subject input.
function applyComposeFieldStyle(field) {
  field.style.flex = "1 1 auto";
  field.style.height = "22px";
  field.style.background = "var(--bg-window)";
  field.style.color = "rgb(var(--c-fg))";
  field.style.border = "1px solid rgb(var(--c-accent) / 0.4)";
  field.style.padding = "0 6px";
  field.style.fontSize = "12px";
  field.style.fontFamily = "inherit";
  field.style.boxSizing = "border-box";
}

// Footer action button (Discard / Send) — small inline pill.
function applyComposeButtonStyle(btn) {
  btn.style.height = "22px";
  btn.style.padding = "0 10px";
  btn.style.border = "1px solid rgb(var(--c-accent) / 0.4)";
  btn.style.background = "var(--bg-button)";
  btn.style.color = "rgb(var(--c-fg))";
  btn.style.fontSize = "12px";
  btn.style.cursor = "var(--cursor-pointer)";
  btn.addEventListener("mouseenter", () => {
    if (!btn.disabled) btn.style.background = "rgb(var(--c-accent) / 0.12)";
  });
  btn.addEventListener("mouseleave", () => {
    btn.style.background = "var(--bg-button)";
  });
}

async function buildComposeWindow(entry) {
  entry.win = await mountWindow({
    app: "mail",
    title: "mail:" + entry.sessionId,
    label: "New Message",
    minimized: true,
    isolated: true,
    width: isMobile() ? undefined : 480,
    height: isMobile() ? undefined : 380,
    body: () => buildComposeBody(entry),
    // The window is isolated, so its content lives in a shadow root
    // passed here as `root`; capture it (chrome stays on the window
    // element). Each compose window has its own root.
    setup: (win, root) => {
      entry.root = root;
    },
  });

  entry.rosterUnsub = busOn(TOPIC_ROSTER, () => refreshToLabel(entry));

  entry.subjEl.value = entry.initial.subject;
  entry.bodyEl.value = entry.initial.body;
  if (entry.initial.to) {
    registerKnownPeer(entry.initial.to, entry.initial.toName || "");
    setRecipient(entry, entry.initial.to, entry.initial.toName || "");
  }

  entry.subjEl.addEventListener("input", () => scheduleAutosave(entry));
  entry.bodyEl.addEventListener("input", () => scheduleAutosave(entry));

  entry.toBtn.addEventListener("click", () => openToPicker(entry));
  entry.discardBtn.addEventListener("click", () => discard(entry));
  entry.sendBtn.addEventListener("click", () =>
    send(entry).catch((e) => console.error("[mail] send:", e)),
  );

  showWindowGroup(entry.win);
  setTimeout(() => entry.bodyEl.focus(), 80);
}

function setRecipient(entry, pubkey, name) {
  entry.toBtn.dataset.value = pubkey || "";
  refreshToLabel(entry, name);
  scheduleAutosave(entry);
}

function refreshToLabel(entry, knownName) {
  const pubkey = entry.toBtn.dataset.value || "";
  if (!pubkey) {
    entry.toLabelEl.textContent = "Select recipient…";
    entry.toLabelEl.style.opacity = "0.55";
    return;
  }
  entry.toLabelEl.style.opacity = "";
  let name = knownName;
  if (name === undefined) {
    const peer = getKnownPeers().find((p) => p.pubkey === pubkey);
    name = peer?.screenName || "";
  }
  entry.toLabelEl.textContent = name
    ? `${name} · ${pubkey.slice(0, 12)}…`
    : `${pubkey.slice(0, 12)}…`;
}

async function openToPicker(entry) {
  const rect = entry.toBtn.getBoundingClientRect();
  const me = currentIdentity();

  const ab = await import("../../address-book.js");
  await ab.load();
  const bookEntries = ab
    .getAll()
    .filter((c) => c.mailPubkey)
    .sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  const bookKeys = new Set(bookEntries.map((c) => c.mailPubkey.toLowerCase()));

  const peers = getKnownPeers()
    .filter((p) => !bookKeys.has((p.pubkey || "").toLowerCase()))
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));

  const items = [];
  if (bookEntries.length > 0) {
    items.push({ header: "Address Book" });
    for (const c of bookEntries) {
      const name = c.title || "(unnamed)";
      items.push({
        label: `${name} · ${c.mailPubkey.slice(0, 12)}…`,
        action: () => setRecipient(entry, c.mailPubkey, name),
      });
    }
  }
  if (peers.length > 0) {
    items.push({ header: bookEntries.length > 0 ? "Other peers" : "Known peers" });
    for (const p of peers) {
      const isSelf = p.pubkey === me.signingPubkey;
      const name = p.screenName || "(unnamed)";
      const suffix = isSelf ? " — yourself" : "";
      items.push({
        label: `${name} · ${p.pubkey.slice(0, 12)}…${suffix}`,
        action: () => setRecipient(entry, p.pubkey, p.screenName || ""),
      });
    }
  }
  if (bookEntries.length === 0 && peers.length === 0) {
    items.push({ header: "No known peers yet" });
  }
  items.push({ separator: true });
  items.push({ label: "Paste pubkey…", action: () => promptForPubkey(entry) });

  openContextMenu(rect.left, rect.bottom + 2, items);
}

async function promptForPubkey(entry) {
  const body = document.createElement("div");

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "64 hex characters";
  input.spellcheck = false;
  // Wider field for the 64-char hex pubkey paste.
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  input.style.height = "26px";
  input.style.padding = "0 8px";
  input.style.background = "var(--bg-window)";
  input.style.color = "rgb(var(--c-fg))";
  input.style.border = "1px solid rgb(var(--c-accent) / 0.4)";
  input.style.fontFamily = "'VT323', monospace";
  input.style.fontSize = "13px";
  body.appendChild(input);

  const help = document.createElement("div");
  help.textContent = "Ask the recipient to copy their Mail address from the Mail toolbar.";
  help.style.marginTop = "6px";
  help.style.fontSize = "11px";
  help.style.opacity = "0.65";
  body.appendChild(help);

  const saveRow = document.createElement("div");
  saveRow.style.display = "flex";
  saveRow.style.alignItems = "center";
  saveRow.style.gap = "4px";
  saveRow.style.marginTop = "10px";
  saveRow.style.fontFamily = "'VT323', monospace";
  saveRow.style.fontSize = "13px";

  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.id = "mail-compose-paste-save";
  const cbLabel = document.createElement("label");
  cbLabel.htmlFor = cb.id;
  cbLabel.textContent = " Save to Address Book as: ";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.placeholder = "Name";
  nameInput.spellcheck = false;
  applyTextInputStyle(nameInput);
  saveRow.appendChild(cb);
  saveRow.appendChild(cbLabel);
  saveRow.appendChild(nameInput);
  body.appendChild(saveRow);

  setTimeout(() => input.focus(), 0);

  const ok = await customDialog({
    title: "Add recipient by pubkey",
    body,
    okLabel: "Add",
    cancelLabel: "Cancel",
  });
  if (!ok) return;
  const hex = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    setStatus(entry, "invalid pubkey");
    return;
  }
  registerKnownPeer(hex, "");
  let name = "";
  if (cb.checked && nameInput.value.trim()) {
    name = nameInput.value.trim();
    try {
      const ab = await import("../../address-book.js");
      const existing = (await ab.load(), ab.findByMailPubkey(hex));
      if (existing) await ab.upsert({ id: existing.id, title: name });
      else await ab.upsert({ title: name, mailPubkey: hex });
    } catch (e) {
      console.warn("[mail] save to address book:", e);
    }
  }
  setRecipient(entry, hex, name);
}

function setStatus(entry, msg) {
  if (entry.statusEl) entry.statusEl.textContent = msg || "";
}

function scheduleAutosave(entry) {
  entry.dirty = true;
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(
    () => flushDraft(entry).catch((e) => console.error("[mail] autosave:", e)),
    AUTOSAVE_MS,
  );
}

async function flushDraft(entry) {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (entry.sent || entry.discarded) return;
  if (!entry.dirty) return;
  const me = currentIdentity();
  const envelope = {
    v: 1,
    msgId: entry.msgId,
    from: me.signingPubkey,
    fromName: me.screenName,
    to: entry.toBtn.dataset.value || "",
    toName: "",
    subject: entry.subjEl.value || "",
    body: entry.bodyEl.value || "",
    sentAt: Date.now(),
  };
  if (entry.draftId) {
    await updateEnvelope(entry.draftId, envelope);
  } else {
    const { id } = await writeMessage("Drafts", envelope);
    entry.draftId = id;
  }
  entry.dirty = false;
  setStatus(entry, "draft saved " + new Date().toLocaleTimeString());
}

async function loadDraftInto(entry, draftId) {
  const env = await readEnvelope(draftId);
  if (!env) return;
  entry.msgId = env.msgId || entry.msgId;
  entry.subjEl.value = env.subject || "";
  entry.bodyEl.value = env.body || "";
  if (env.to) {
    registerKnownPeer(env.to, env.toName || "");
    setRecipient(entry, env.to, env.toName || "");
  }
}

async function discard(entry) {
  if (entry.draftId) {
    try {
      await removeById(entry.draftId);
    } catch (e) {
      console.warn("[mail] discard remove:", e);
    }
  }
  entry.discarded = true;
  entry.dirty = false;
  cleanup(entry);
}

async function send(entry) {
  if (entry.sending) return;
  const to = (entry.toBtn.dataset.value || "").trim();
  if (!/^[0-9a-f]{64}$/.test(to)) {
    setStatus(entry, "choose or paste a recipient pubkey");
    return;
  }
  entry.sending = true;
  entry.sendBtn.disabled = true;
  setStatus(entry, "queueing…");
  await flushDraft(entry);
  const me = currentIdentity();
  const envelope = {
    v: 1,
    msgId: entry.msgId,
    from: me.signingPubkey,
    fromName: me.screenName,
    to,
    toName: "",
    subject: entry.subjEl.value || "",
    body: entry.bodyEl.value || "",
    sentAt: Date.now(),
    attempts: 0,
    lastAttemptAt: 0,
  };
  envelope.sig = await signEnvelope(envelope, me.signingPrivateKey);
  if (entry.draftId) {
    await updateEnvelope(entry.draftId, envelope);
    const srcPath = await pathFor(entry.draftId);
    if (srcPath) {
      const sanitized =
        (envelope.subject || "(no subject)").replace(/[/\\:*?"<>|\n\r\t]+/g, " ").trim() ||
        "(no subject)";
      const dstPath = await uniqueOutboxPath(sanitized);
      await vfsMove(srcPath, dstPath);
    }
  } else {
    await writeMessage("Outbox", envelope);
  }
  entry.sent = true;
  setStatus(entry, "queued");
  busEmit(TOPIC_OUTBOX);
  retryAllPending().catch((e) => console.error("[mail] kick retry:", e));
  cleanup(entry);
}

async function uniqueOutboxPath(name) {
  const base = "/Home/Library/Mail/Outbox/" + name;
  const hit = await vfsStat(base).catch(() => null);
  if (!hit) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = base + "-" + i;
    const h = await vfsStat(candidate).catch(() => null);
    if (!h) return candidate;
  }
  return base;
}

function cleanup(entry) {
  if (entry.rosterUnsub) {
    try {
      entry.rosterUnsub();
    } catch {}
    entry.rosterUnsub = null;
  }
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (entry.win) hideWindowGroup(entry.win);
  composeWindows.delete(entry.sessionId);
}

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of composeWindows.values()) {
    if (entry.win === win) {
      flushDraft(entry).catch((e) => console.error("[mail] flush on close:", e));
      composeWindows.delete(entry.sessionId);
      return;
    }
  }
});

window.addEventListener("pagehide", () => {
  for (const entry of composeWindows.values()) {
    flushDraft(entry).catch(() => {});
  }
});
