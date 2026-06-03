import { importCss } from "../../css-import.js";
// Same per-URL-cached sheet the main window adopts (importCss dedupes by
// URL), adopted into each compose window's shadow root via the manifest
// `styles`. The window is isolated, so the page's CSS can't leak in.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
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

async function buildComposeWindow(entry) {
  entry.win = await mountWindow({
    app: "mail",
    title: "mail:" + entry.sessionId,
    label: "New Message",
    minimized: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("legacy/apps/mail/template.html", "tpl-mail-compose"),
    // The window is isolated, so its content lives in a shadow root passed
    // here as `root`; capture it for all body queries (chrome stays on the
    // window element). Each compose window has its own root.
    setup: (win, root) => {
      entry.root = root;
    },
  });
  if (!isMobile()) {
    entry.win.style.width = "480px";
    entry.win.style.height = "380px";
  }

  const root = entry.root;
  entry.toBtn = root.querySelector(".mail-compose-to");
  entry.toLabelEl = root.querySelector(".mail-compose-to-label");
  entry.subjEl = root.querySelector(".mail-compose-subject");
  entry.bodyEl = root.querySelector(".mail-compose-body-text");
  entry.discardBtn = root.querySelector(".mail-compose-discard");
  entry.sendBtn = root.querySelector(".mail-compose-send");
  entry.statusEl = root.querySelector(".mail-compose-status");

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
    return;
  }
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
  input.className = "mail-compose-paste-input";
  input.placeholder = "64 hex characters";
  input.spellcheck = false;
  body.appendChild(input);
  const help = document.createElement("div");
  help.className = "mail-compose-paste-help";
  help.textContent = "Ask the recipient to copy their Mail address from the Mail toolbar.";
  body.appendChild(help);

  const saveRow = document.createElement("div");
  saveRow.className = "mail-compose-paste-save";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.id = "mail-compose-paste-save";
  const cbLabel = document.createElement("label");
  cbLabel.htmlFor = cb.id;
  cbLabel.textContent = " Save to Address Book as: ";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "mail-compose-paste-name";
  nameInput.placeholder = "Name";
  nameInput.spellcheck = false;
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
