import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { removeById, pathFor, move as vfsMove } from '../../vfs/index.js';
import {
  writeMessage,
  updateEnvelope,
  readEnvelope,
} from './store.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from './identity.js';
import { signEnvelope, newMsgId } from './protocol.js';
import {
  getKnownPeers,
  resolvePeerId,
  registerKnownPeer,
  retryAllPending,
  TOPIC_ROSTER,
} from './net.js';

const AUTOSAVE_MS = 400;
const composeWindows = new Map();   // sessionId → entry

let counter = 0;

export async function openCompose({ to, toName, subject, body, draftId } = {}) {
  await loadIdentity();
  if (draftId) {
    for (const entry of composeWindows.values()) {
      if (entry.draftId === draftId) { showWindowGroup(entry.win); return entry; }
    }
  }
  const sessionId = 'compose-' + (++counter) + '-' + Date.now().toString(36);
  const entry = {
    sessionId,
    win: null,
    draftId: draftId || null,
    msgId: newMsgId(),
    initial: { to: to || '', toName: toName || '', subject: subject || '', body: body || '' },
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
  entry.win = await mountApp({
    app: 'mail',
    title: 'mail:' + entry.sessionId,
    label: 'NEW MESSAGE',
    minimized: true,
    body: () => loadTemplate('js/apps/mail/template.html', 'tpl-mail-compose'),
  });
  entry.win.style.width = '480px';
  entry.win.style.height = '380px';

  entry.toEl = entry.win.querySelector('.mail-compose-to');
  entry.subjEl = entry.win.querySelector('.mail-compose-subject');
  entry.bodyEl = entry.win.querySelector('.mail-compose-body-text');
  entry.pasteBtn = entry.win.querySelector('.mail-compose-paste-pk');
  entry.discardBtn = entry.win.querySelector('.mail-compose-discard');
  entry.sendBtn = entry.win.querySelector('.mail-compose-send');
  entry.statusEl = entry.win.querySelector('.mail-compose-status');

  populateRecipients(entry);
  entry.rosterUnsub = busOn(TOPIC_ROSTER, () => populateRecipients(entry));

  entry.subjEl.value = entry.initial.subject;
  entry.bodyEl.value = entry.initial.body;
  if (entry.initial.to) {
    registerKnownPeer(entry.initial.to, entry.initial.toName || '');
    populateRecipients(entry);
    entry.toEl.value = entry.initial.to;
  }

  entry.subjEl.addEventListener('input', () => scheduleAutosave(entry));
  entry.bodyEl.addEventListener('input', () => scheduleAutosave(entry));
  entry.toEl.addEventListener('change', () => scheduleAutosave(entry));

  entry.pasteBtn.addEventListener('click', () => promptForPubkey(entry));
  entry.discardBtn.addEventListener('click', () => discard(entry));
  entry.sendBtn.addEventListener('click', () => send(entry).catch(e => console.error('[mail] send:', e)));

  showWindowGroup(entry.win);
  setTimeout(() => entry.bodyEl.focus(), 80);
}

function populateRecipients(entry) {
  const me = currentIdentity();
  const peers = getKnownPeers().filter(p => p.pubkey !== me.signingPubkey);
  peers.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  const prior = entry.toEl.value;
  entry.toEl.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = peers.length === 0 ? '(no peers known yet)' : 'Select recipient…';
  entry.toEl.appendChild(placeholder);
  for (const p of peers) {
    const opt = document.createElement('option');
    opt.value = p.pubkey;
    const name = p.screenName || '(unnamed)';
    opt.textContent = `${name}  ·  ${p.pubkey.slice(0, 12)}…`;
    entry.toEl.appendChild(opt);
  }
  if (prior) {
    const exists = peers.some(p => p.pubkey === prior);
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = prior;
      opt.textContent = prior.slice(0, 12) + '… (offline)';
      entry.toEl.appendChild(opt);
    }
    entry.toEl.value = prior;
  }
}

function promptForPubkey(entry) {
  const raw = prompt('Paste recipient Mail pubkey (64 hex chars):');
  if (!raw) return;
  const hex = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    setStatus(entry, 'invalid pubkey');
    return;
  }
  registerKnownPeer(hex, '');
  populateRecipients(entry);
  entry.toEl.value = hex;
  scheduleAutosave(entry);
}

function setStatus(entry, msg) {
  if (entry.statusEl) entry.statusEl.textContent = msg || '';
}

function scheduleAutosave(entry) {
  entry.dirty = true;
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushDraft(entry).catch(e => console.error('[mail] autosave:', e)), AUTOSAVE_MS);
}

async function flushDraft(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (entry.sent || entry.discarded) return;
  if (!entry.dirty) return;
  const me = currentIdentity();
  const envelope = {
    v: 1,
    msgId: entry.msgId,
    from: me.signingPubkey,
    fromName: me.screenName,
    to: entry.toEl.value || '',
    toName: '',
    subject: entry.subjEl.value || '',
    body: entry.bodyEl.value || '',
    sentAt: Date.now(),
  };
  if (entry.draftId) {
    await updateEnvelope(entry.draftId, envelope);
  } else {
    const { id } = await writeMessage('Drafts', envelope);
    entry.draftId = id;
  }
  entry.dirty = false;
  setStatus(entry, 'draft saved ' + new Date().toLocaleTimeString());
}

async function loadDraftInto(entry, draftId) {
  const env = await readEnvelope(draftId);
  if (!env) return;
  entry.msgId = env.msgId || entry.msgId;
  entry.subjEl.value = env.subject || '';
  entry.bodyEl.value = env.body || '';
  if (env.to) {
    registerKnownPeer(env.to, env.toName || '');
    populateRecipients(entry);
    entry.toEl.value = env.to;
  }
}

async function discard(entry) {
  if (entry.draftId) {
    try { await removeById(entry.draftId); }
    catch (e) { console.warn('[mail] discard remove:', e); }
  }
  entry.discarded = true;
  entry.dirty = false;
  cleanup(entry);
}

async function send(entry) {
  if (entry.sending) return;
  const to = entry.toEl.value.trim();
  if (!/^[0-9a-f]{64}$/.test(to)) {
    setStatus(entry, 'choose or paste a recipient pubkey');
    return;
  }
  entry.sending = true;
  entry.sendBtn.disabled = true;
  setStatus(entry, 'queueing…');
  await flushDraft(entry);
  const me = currentIdentity();
  const envelope = {
    v: 1,
    msgId: entry.msgId,
    from: me.signingPubkey,
    fromName: me.screenName,
    to,
    toName: '',
    subject: entry.subjEl.value || '',
    body: entry.bodyEl.value || '',
    sentAt: Date.now(),
    attempts: 0,
    lastAttemptAt: 0,
  };
  envelope.sig = await signEnvelope(envelope, me.signingPrivateKey);
  if (entry.draftId) {
    await updateEnvelope(entry.draftId, envelope);
    const srcPath = await pathFor(entry.draftId);
    if (srcPath) {
      const sanitized = (envelope.subject || '(no subject)').replace(/[\/\\:*?"<>|\n\r\t]+/g, ' ').trim() || '(no subject)';
      const dstPath = await uniqueOutboxPath(sanitized);
      await vfsMove(srcPath, dstPath);
    }
  } else {
    await writeMessage('Outbox', envelope);
  }
  entry.sent = true;
  setStatus(entry, 'queued');
  retryAllPending().catch(e => console.error('[mail] kick retry:', e));
  cleanup(entry);
}

async function uniqueOutboxPath(name) {
  const { stat: vfsStat } = await import('../../vfs/index.js');
  const base = '/Home/Mail/Outbox/' + name;
  const hit = await vfsStat(base).catch(() => null);
  if (!hit) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = base + '-' + i;
    const h = await vfsStat(candidate).catch(() => null);
    if (!h) return candidate;
  }
  return base;
}

function cleanup(entry) {
  if (entry.rosterUnsub) { try { entry.rosterUnsub(); } catch {} entry.rosterUnsub = null; }
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (entry.win) hideWindowGroup(entry.win);
  composeWindows.delete(entry.sessionId);
}

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of composeWindows.values()) {
    if (entry.win === win) {
      flushDraft(entry).catch(e => console.error('[mail] flush on close:', e));
      composeWindows.delete(entry.sessionId);
      return;
    }
  }
});

window.addEventListener('pagehide', () => {
  for (const entry of composeWindows.values()) {
    flushDraft(entry).catch(() => {});
  }
});
