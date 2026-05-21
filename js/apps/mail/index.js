import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountWindow, getSingletonWindow } from '../../app-mount.js';
import { isMobile } from '../../mobile.js';
import { loadTemplate } from '../../template-loader.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { toggleAppVisibility } from '../../app-registry.js';
import { on as busOn } from '../../bus.js';
import { moveToTrash, pathFor } from '../../vfs/index.js';
import {
  listFolder,
  markRead,
} from './store.js';
import {
  start as startNet,
  registerKnownPeer,
  TOPIC_RECEIVED,
  TOPIC_SENT,
  TOPIC_OUTBOX,
} from './net.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from './identity.js';
import { openCompose } from './compose.js';
import { ensureTray, updateUnread } from './tray.js';

// Preview-renderer registry. Other apps (e.g. Calendar) register a
// renderer for a specific envelope `kind` to inject custom UI into the
// preview pane — Accept/Decline buttons on an invite, for instance.
// Lives at module scope (not on the instance) so registrations from
// other apps survive close-and-reopen cycles without re-binding.
const previewRenderers = new Map();

export function registerPreviewRenderer(kind, fn) {
  if (typeof kind !== 'string' || typeof fn !== 'function') return;
  previewRenderers.set(kind, fn);
}

export function create() {
  let mainWin = null;
  const els = {};
  let currentFolder = 'Inbox';
  let currentList = [];
  let selectedId = null;
  const busUnsubs = [];

  function isVisible() {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains('minimized') && !mainWin.dataset.closed;
  }

  async function show() {
    await loadIdentity();
    const w = await mountWindow({
      app: 'mail',
      singleton: true,
      title: 'Mail',
      label: 'Mail',
      minimized: true,
      body: () => loadTemplate('js/apps/mail/template.html', 'tpl-mail'),
      setup: wireUp,
    });
    ensureTray({ onClick: () => toggleAppVisibility('mail') });
    showWindowGroup(w);
    await refreshList();
    await refreshUnread();
    startNet().catch(e => console.error('[mail] net start:', e));
  }

  function hide() {
    if (mainWin) hideWindowGroup(mainWin);
  }

  function openFile(entry) {
    if (!entry?.path) { show(); return; }
    if (entry.path.startsWith('/Home/Library/Mail/Drafts/')) {
      openCompose({ draftId: entry.id }).catch(e => console.error('[mail] open draft:', e));
      return;
    }
    show();
  }

  function quit() {
    for (const un of busUnsubs) { try { un(); } catch {} }
    busUnsubs.length = 0;
  }

  function wireUp(w) {
    mainWin = w;
    if (!isMobile()) {
      mainWin.style.width = '720px';
      mainWin.style.height = '440px';
    }
    els.composeBtn = mainWin.querySelector('.mail-compose-btn');
    els.replyBtn = mainWin.querySelector('.mail-reply-btn');
    els.forwardBtn = mainWin.querySelector('.mail-forward-btn');
    els.deleteBtn = mainWin.querySelector('.mail-delete-btn');
    els.idValue = mainWin.querySelector('.mail-identity-value');
    els.idCopy = mainWin.querySelector('.mail-identity-copy');
    els.folders = mainWin.querySelectorAll('.mail-folder');
    els.list = mainWin.querySelector('.mail-list');
    els.listEmpty = mainWin.querySelector('.mail-list-empty');
    els.previewEmpty = mainWin.querySelector('.mail-preview-empty');
    els.previewContent = mainWin.querySelector('.mail-preview-content');
    els.previewFrom = mainWin.querySelector('.mail-preview-from');
    els.previewTo = mainWin.querySelector('.mail-preview-to');
    els.previewSubject = mainWin.querySelector('.mail-preview-subject');
    els.previewTime = mainWin.querySelector('.mail-preview-time');
    els.previewBody = mainWin.querySelector('.mail-preview-body');

    const me = currentIdentity();
    els.idValue.textContent = me.signingPubkey;
    els.idValue.title = me.screenName ? `${me.screenName} — click to copy` : 'Click to copy';
    els.idValue.addEventListener('click', () => copyAddress(me.signingPubkey));
    els.idCopy.addEventListener('click', () => copyAddress(me.signingPubkey));

    els.composeBtn.addEventListener('click', () => {
      openCompose().catch(e => console.error('[mail] compose:', e));
    });
    els.replyBtn.addEventListener('click', () => onReply());
    els.forwardBtn.addEventListener('click', () => onForward());
    els.deleteBtn.addEventListener('click', () => onDelete());
    els.previewFrom.addEventListener('click', () => onFromClick().catch(e => console.error('[mail] from click:', e)));

    for (const f of els.folders) {
      f.addEventListener('click', () => selectFolder(f.dataset.folder));
    }
    highlightFolder();

    busUnsubs.push(busOn(TOPIC_RECEIVED, async ({ envelope }) => {
      if (envelope?.from) registerKnownPeer(envelope.from, envelope.fromName || '');
      await refreshUnread();
      if (isVisible() && currentFolder === 'Inbox') await refreshList();
    }));
    busUnsubs.push(busOn(TOPIC_SENT, async () => {
      if (isVisible() && (currentFolder === 'Outbox' || currentFolder === 'Sent')) await refreshList();
    }));
    busUnsubs.push(busOn(TOPIC_OUTBOX, async () => {
      if (isVisible() && currentFolder === 'Outbox') await refreshList();
    }));
  }

  function highlightFolder() {
    for (const f of els.folders) {
      if (f.dataset.folder === currentFolder) f.setAttribute('data-selected', '1');
      else f.removeAttribute('data-selected');
    }
  }

  async function selectFolder(folder) {
    currentFolder = folder;
    selectedId = null;
    highlightFolder();
    clearPreview();
    await refreshList();
  }

  async function refreshList() {
    if (!els.list) return;
    currentList = await listFolder(currentFolder);
    els.list.replaceChildren();
    if (currentList.length === 0) {
      els.listEmpty.hidden = false;
      return;
    }
    els.listEmpty.hidden = true;
    for (const item of currentList) {
      const li = document.createElement('li');
      li.className = 'mail-list-item';
      li.dataset.id = item.id;
      if (currentFolder === 'Inbox' && !item.envelope.readAt) li.dataset.unread = '1';

      const fromSpan = document.createElement('span');
      fromSpan.className = 'mail-list-from';
      fromSpan.textContent = currentFolder === 'Inbox'
        ? (item.envelope.fromName || shortPub(item.envelope.from))
        : 'To: ' + (item.envelope.toName || shortPub(item.envelope.to));
      li.appendChild(fromSpan);

      const subjSpan = document.createElement('span');
      subjSpan.className = 'mail-list-subject';
      subjSpan.textContent = item.envelope.subject || '(no subject)';
      if (currentFolder === 'Outbox') {
        const status = document.createElement('span');
        status.className = 'mail-list-status';
        status.textContent = item.envelope.attempts > 0 ? 'attempts: ' + item.envelope.attempts : 'queued';
        subjSpan.appendChild(status);
      }
      li.appendChild(subjSpan);

      const time = document.createElement('span');
      time.className = 'mail-list-time';
      time.textContent = relTime(item.envelope.sentAt);
      li.appendChild(time);

      li.addEventListener('click', () => selectMessage(item.id));
      els.list.appendChild(li);

      if (item.envelope.from) registerKnownPeer(item.envelope.from, item.envelope.fromName || '');
      if (item.envelope.to) registerKnownPeer(item.envelope.to, item.envelope.toName || '');
    }
    if (selectedId) {
      const li = els.list.querySelector(`.mail-list-item[data-id="${selectedId}"]`);
      if (li) li.setAttribute('data-selected', '1');
    }
  }

  async function selectMessage(id) {
    selectedId = id;
    for (const li of els.list.querySelectorAll('.mail-list-item')) {
      if (li.dataset.id === id) li.setAttribute('data-selected', '1');
      else li.removeAttribute('data-selected');
    }
    const item = currentList.find(x => x.id === id);
    if (!item) { clearPreview(); return; }
    showPreview(item.envelope);
    if (currentFolder === 'Inbox' && !item.envelope.readAt) {
      await markRead(id);
      const li = els.list.querySelector(`.mail-list-item[data-id="${id}"]`);
      if (li) delete li.dataset.unread;
      await refreshUnread();
    }
  }

  function showPreview(env) {
    els.previewEmpty.hidden = true;
    els.previewContent.hidden = false;
    els.previewFrom.textContent = (env.fromName || '') + ' <' + shortPub(env.from) + '>';
    els.previewFrom.dataset.pubkey = env.from || '';
    els.previewFrom.dataset.fromName = env.fromName || '';
    els.previewFrom.classList.toggle('mail-preview-from-link', !!env.from);
    els.previewTo.textContent = (env.toName || '') + ' <' + shortPub(env.to) + '>';
    els.previewSubject.textContent = env.subject || '(no subject)';
    els.previewTime.textContent = new Date(env.sentAt).toLocaleString();
    // Custom-kind renderer (e.g. calendar-invite). The renderer owns the
    // body's DOM — Mail just hands over the container and the envelope.
    const renderer = env.kind ? previewRenderers.get(env.kind) : null;
    els.previewBody.replaceChildren();
    if (renderer) {
      try { renderer(env, els.previewBody); }
      catch (e) {
        console.error('[mail] preview renderer threw:', e);
        els.previewBody.textContent = env.body || '';
      }
    } else {
      els.previewBody.textContent = env.body || '';
    }
    els.replyBtn.disabled = false;
    els.forwardBtn.disabled = false;
    els.deleteBtn.disabled = false;
  }

  async function onFromClick() {
    const pubkey = els.previewFrom.dataset.pubkey || '';
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return;
    const fromName = els.previewFrom.dataset.fromName || '';
    const ab = await import('../../address-book.js');
    await ab.load();
    const existing = ab.findByMailPubkey(pubkey);
    const { loadAppModule } = await import('../../app-registry.js');
    const cardsMod = await loadAppModule('cards');
    if (existing) {
      await cardsMod.show({ focusCardId: existing.id });
      return;
    }
    const { customDialog } = await import('../../dialog.js');
    const body = document.createElement('div');
    const intro = document.createElement('div');
    intro.textContent = `Save ${fromName || shortPub(pubkey)} to Address Book?`;
    body.appendChild(intro);
    const nameRow = document.createElement('div');
    nameRow.style.marginTop = '8px';
    const lbl = document.createElement('label');
    lbl.textContent = 'Name: ';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = fromName || '';
    nameInput.className = 'mail-compose-paste-name';
    nameInput.spellcheck = false;
    nameRow.appendChild(lbl);
    nameRow.appendChild(nameInput);
    body.appendChild(nameRow);
    setTimeout(() => nameInput.focus(), 0);
    const ok = await customDialog({
      title: 'New card',
      body,
      okLabel: 'Open Card',
      cancelLabel: 'Cancel',
    });
    if (!ok) return;
    const title = nameInput.value.trim() || fromName || '(unnamed)';
    const card = await ab.upsert({ title, mailPubkey: pubkey });
    await cardsMod.show({ focusCardId: card.id });
  }

  function clearPreview() {
    els.previewEmpty.hidden = false;
    els.previewContent.hidden = true;
    els.replyBtn.disabled = true;
    els.forwardBtn.disabled = true;
    els.deleteBtn.disabled = true;
  }

  function onReply() {
    const item = currentList.find(x => x.id === selectedId);
    if (!item) return;
    const env = item.envelope;
    const quoted = (env.body || '').split('\n').map(l => '> ' + l).join('\n');
    openCompose({
      to: env.from,
      toName: env.fromName,
      subject: env.subject?.startsWith('Re: ') ? env.subject : 'Re: ' + (env.subject || ''),
      body: '\n\nOn ' + new Date(env.sentAt).toLocaleString() + ', ' + (env.fromName || shortPub(env.from)) + ' wrote:\n' + quoted,
    }).catch(e => console.error('[mail] reply:', e));
  }

  function onForward() {
    const item = currentList.find(x => x.id === selectedId);
    if (!item) return;
    const env = item.envelope;
    const header = '---------- Forwarded message ----------\nFrom: ' + (env.fromName || '') + ' <' + env.from + '>\nDate: ' + new Date(env.sentAt).toLocaleString() + '\nSubject: ' + (env.subject || '') + '\n\n';
    openCompose({
      subject: env.subject?.startsWith('Fwd: ') ? env.subject : 'Fwd: ' + (env.subject || ''),
      body: header + (env.body || ''),
    }).catch(e => console.error('[mail] forward:', e));
  }

  async function onDelete() {
    const item = currentList.find(x => x.id === selectedId);
    if (!item) return;
    const path = await pathFor(item.id);
    if (!path) return;
    try { await moveToTrash(path); }
    catch (e) { console.error('[mail] delete:', e); return; }
    selectedId = null;
    clearPreview();
    await refreshList();
    await refreshUnread();
  }

  async function refreshUnread() {
    try {
      const inbox = await listFolder('Inbox');
      const count = inbox.filter(x => !x.envelope.readAt).length;
      const folderEl = mainWin?.querySelector('.mail-folder[data-folder="Inbox"] .mail-folder-count');
      if (folderEl) {
        folderEl.textContent = String(count);
        folderEl.hidden = count === 0;
      }
      const outbox = await listFolder('Outbox');
      const outEl = mainWin?.querySelector('.mail-folder[data-folder="Outbox"] .mail-folder-count');
      if (outEl) {
        outEl.textContent = String(outbox.length);
        outEl.hidden = outbox.length === 0;
      }
      updateUnread(count);
    } catch (e) {
      console.error('[mail] refreshUnread:', e);
    }
  }

  async function copyAddress(pubkey) {
    try {
      await navigator.clipboard.writeText(pubkey);
      const orig = els.idCopy.textContent;
      els.idCopy.textContent = 'Copied!';
      els.idCopy.disabled = true;
      setTimeout(() => {
        els.idCopy.textContent = orig;
        els.idCopy.disabled = false;
      }, 1200);
    } catch (e) {
      console.error('[mail] copy:', e);
    }
  }

  return { show, hide, isVisible, openFile, quit };
}

function shortPub(p) {
  if (!p) return '';
  return p.slice(0, 12) + '…';
}

function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + 'm ago';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'h ago';
  const days = Math.floor(hrs / 24);
  if (days < 7) return days + 'd ago';
  return new Date(ts).toLocaleDateString();
}
