// Text's sharing surface. Owns the Y.Doc + Awareness lifecycle, the
// textarea↔Y.Text binding, the slug dialog, and the transient peer
// window. Hands sync transport off to js/collab/y-session.js.
//
// At most one share per process — matches Paint's posture. Trying to
// share a second window while one is active leaves the first.

import { Y, awarenessProtocol } from '../../../vendor/yjs/yjs.mjs';
import { joinSession } from '../../collab/y-session.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from '../../identity.js';
import { promptDialog } from '../../dialog.js';
import { loadTemplate } from '../../template-loader.js';
import { mountWindow } from '../../app-mount.js';
import { closeWindow } from '../../window-actions.js';
import { networkState } from '../../network/index.js';
import { cursorColorForPubkey } from '../../cursor-colors.js';

const APP_ID = 'cb-text';

// At most one Text window may be sharing globally.
let sharedEntry = null;
/**
 * @type {{
 *   slug: string,
 *   ydoc: any,
 *   yText: any,
 *   awareness: any,
 *   transport: { leave: () => Promise<void> },
 *   lastSnapshot: string,
 *   memberCount: number,
 *   leaving: boolean,
 *   handlers: { onInput: () => void, onObserve: (event: any) => void },
 *   teardownOverlay: (() => void) | null,
 *   hooks: object,
 * } | null}
 */
let session = null;

export function isSharing(entry) {
  return sharedEntry === entry && session !== null;
}

export function currentSlug() {
  return session?.slug || null;
}

// Read the current owner-side text from the Y.Text. Used by the
// debounced VFS save in index.js so saves reflect collaborative
// edits, not just the textarea (which only the owner sees).
export function currentText(entry) {
  if (sharedEntry !== entry || !session) return null;
  return session.yText.toString();
}

// ── Slug sanitation (mirrors Paint) ────────────────────────────────────
function sanitizeSlug(raw) {
  return String(raw || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ── Public API ─────────────────────────────────────────────────────────

// Open the share-slug dialog. On confirm, start a session as owner.
// Uses mountWindow utility style (matches Paint's share dialog pattern)
// since customDialog returns bool and doesn't expose bodyEl/close().
export async function openShareDialog(entry, getLastSlug, setLastSlug, hooks = {}) {
  if (sharedEntry === entry) {
    await stopSharing(entry);
    return;
  }
  const dlg = await mountWindow({
    app: 'text',
    title: 'Share Text',
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    width: 360,
    height: 160,
    body: () => loadTemplate('js/apps/text/template.html', 'tpl-text-share'),
  });

  const input = dlg.querySelector('.text-share-name');
  if (input) input.value = getLastSlug() || '';
  const close = () => { try { closeWindow(dlg); } catch {} };

  const cancelBtn = dlg.querySelector('.text-share-cancel');
  const goBtn = dlg.querySelector('.text-share-go');
  if (cancelBtn) cancelBtn.addEventListener('click', close);
  if (goBtn) {
    goBtn.addEventListener('click', async () => {
      const slug = sanitizeSlug(input?.value ?? '');
      close();
      if (!slug) return;
      setLastSlug(slug);
      try {
        await startSharing(entry, slug, hooks);
      } catch (e) {
        console.error('[text/share] start failed:', e);
      }
    });
  }
  dlg.setKeyHandler?.((e) => {
    if (e.key === 'Enter')  { goBtn?.click(); return true; }
    if (e.key === 'Escape') { close(); return true; }
    return false;
  });
  setTimeout(() => input?.focus(), 40);
}

// Open the join-slug prompt. On confirm, mount a transient peer
// window via the supplied factory (avoids cross-importing Text's
// own mount logic into this module).
export async function openJoinDialog(mountPeerWindow) {
  const slug = await promptDialog('Session name to join?', {
    title: 'Join shared text',
    okLabel: 'Join',
  });
  const clean = sanitizeSlug(slug ?? '');
  if (!clean) return;
  try { await mountPeerWindow(clean); }
  catch (e) { console.error('[text/share] join failed:', e); }
}

// Start sharing `entry`'s textarea on `slug`. Builds a Y.Doc seeded
// with the current textarea content (owner) or empty (peer — see
// startPeerSession below); binds the textarea; joins the session.
export async function startSharing(entry, slug, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (sharedEntry === entry && session && session.slug === slug) return;
  if (session) await leaveSession();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const initial = entry.area.value;
  if (initial) {
    ydoc.transact(() => { yText.insert(0, initial); }, 'local-init');
  }
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  await beginSession(entry, slug, ydoc, yText, awareness, hooks);
  if (typeof hooks.onStart === 'function') {
    try { hooks.onStart(slug); } catch (e) { console.error('[text/share] onStart threw:', e); }
  }
}

// Start a peer session — joins WITHOUT seeding the Y.Text; sync step
// 2 will populate it from the owner.
export async function startPeerSession(entry, slug, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  await beginSession(entry, slug, ydoc, yText, awareness, hooks);
}

export async function stopSharing(entry) {
  if (sharedEntry !== entry) return;
  const hooks = session?.hooks;
  await leaveSession();
  if (typeof hooks?.onStop === 'function') {
    try { hooks.onStop(); } catch (e) { console.error('[text/share] onStop threw:', e); }
  }
}

// Public escape hatch for app onQuit() — stops the active session
// regardless of which entry owns it. Idempotent.
export async function stopActiveSession() {
  if (!sharedEntry) return;
  await stopSharing(sharedEntry);
}

// ── Cursor overlay ─────────────────────────────────────────────────────

function installCursorOverlay(entry, awareness) {
  const wrap = entry.area.closest('.text-area-wrap');
  if (!wrap) return null;
  const layer  = wrap.querySelector('.text-cursors');
  const mirror = wrap.querySelector('.text-cursor-mirror');
  if (!layer || !mirror) return null;

  copyTextareaStyleToMirror(entry.area, mirror);

  let rafId = null;
  let stopped = false;

  // Push our local caret + selection into awareness whenever it
  // moves. selectionchange fires document-wide; filter to our textarea.
  const onSel = () => {
    if (document.activeElement !== entry.area) return;
    const s = entry.area.selectionStart;
    const e = entry.area.selectionEnd;
    const state = awareness.getLocalState() || {};
    awareness.setLocalState({
      ...state,
      cursor: { anchor: s, head: e },
    });
  };
  document.addEventListener('selectionchange', onSel);

  const tick = () => {
    if (stopped) return;
    rafId = requestAnimationFrame(tick);
    render();
  };

  function render() {
    mirror.textContent = entry.area.value;
    mirror.scrollTop = entry.area.scrollTop;
    mirror.scrollLeft = entry.area.scrollLeft;
    const states = awareness.getStates();
    const localId = awareness.clientID;
    const fragment = document.createDocumentFragment();
    for (const [clientId, st] of states) {
      if (clientId === localId) continue;
      const cursor = st?.cursor;
      const user = st?.user;
      if (!cursor || !user) continue;
      const color = cursorColorForPubkey(user.pubkey || String(clientId));
      const { anchor, head } = cursor;
      const a = Math.min(anchor, head), h = Math.max(anchor, head);
      // Caret at head
      const caretRect = positionFor(mirror, head);
      if (caretRect) {
        const caret = document.createElement('div');
        caret.className = 'text-cursor';
        caret.style.left = caretRect.left + 'px';
        caret.style.top  = caretRect.top + 'px';
        caret.style.height = caretRect.height + 'px';
        caret.style.background = color;
        fragment.appendChild(caret);

        const label = document.createElement('div');
        label.className = 'text-cursor-label';
        label.textContent = user.name || 'Anon';
        label.style.left = caretRect.left + 'px';
        label.style.top  = caretRect.top + 'px';
        label.style.background = color;
        fragment.appendChild(label);
      }
      // Selection range
      if (a !== h) {
        const rects = selectionRects(mirror, a, h);
        for (const r of rects) {
          const sel = document.createElement('div');
          sel.className = 'text-cursor-selection';
          sel.style.left   = r.left   + 'px';
          sel.style.top    = r.top    + 'px';
          sel.style.width  = r.width  + 'px';
          sel.style.height = r.height + 'px';
          sel.style.background = color;
          fragment.appendChild(sel);
        }
      }
    }
    layer.replaceChildren(fragment);
  }

  rafId = requestAnimationFrame(tick);

  return () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    document.removeEventListener('selectionchange', onSel);
    layer.replaceChildren();
  };
}

// Copy enough of the textarea's computed style to the mirror that
// per-character positions match. Re-call on resize if you observe drift.
function copyTextareaStyleToMirror(textarea, mirror) {
  const cs = getComputedStyle(textarea);
  const props = [
    'font', 'fontKerning', 'letterSpacing', 'wordSpacing',
    'lineHeight', 'tabSize',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'boxSizing', 'width', 'height',
  ];
  for (const p of props) mirror.style[p] = cs[p];
  mirror.style.borderStyle = 'solid';
  mirror.style.borderColor = 'transparent';
}

// Position of the character boundary at `offset` within the mirror,
// returned in textarea-local coords.
function positionFor(mirror, offset) {
  const text = mirror.textContent;
  const pre = text.slice(0, offset);
  const post = text.slice(offset);
  mirror.textContent = '';
  mirror.appendChild(document.createTextNode(pre));
  const marker = document.createElement('span');
  marker.textContent = '​'; // zero-width to take a layout slot
  mirror.appendChild(marker);
  mirror.appendChild(document.createTextNode(post));
  const mrect = mirror.getBoundingClientRect();
  const r = marker.getBoundingClientRect();
  mirror.textContent = text;
  return {
    left: r.left - mrect.left,
    top:  r.top  - mrect.top,
    height: r.height,
  };
}

// One rect per visual line covering [start, end].
function selectionRects(mirror, start, end) {
  const text = mirror.textContent;
  const pre  = text.slice(0, start);
  const sel  = text.slice(start, end);
  const post = text.slice(end);
  mirror.textContent = '';
  mirror.appendChild(document.createTextNode(pre));
  const span = document.createElement('span');
  span.textContent = sel;
  mirror.appendChild(span);
  mirror.appendChild(document.createTextNode(post));
  const mrect = mirror.getBoundingClientRect();
  const rects = [...span.getClientRects()].map(r => ({
    left:   r.left - mrect.left,
    top:    r.top  - mrect.top,
    width:  r.width,
    height: r.height,
  }));
  mirror.textContent = text;
  return rects;
}

// ── Internals ──────────────────────────────────────────────────────────

function setLocalAwarenessUser(awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: {
      pubkey: id?.signingPubkey || 'anon',
      name: id?.screenName || 'Anonymous',
    },
  });
}

async function beginSession(entry, slug, ydoc, yText, awareness, hooks) {
  sharedEntry = entry;

  const onInput = () => {
    if (!session) return;
    const next = entry.area.value;
    diffApply(yText, session.lastSnapshot, next);
    session.lastSnapshot = next;
  };
  const onObserve = (event) => {
    if (!session) return;
    // Walk the delta; rebuild a target string and reset textarea +
    // caret. (Simple impl — fine for v1; a smarter impl would only
    // splice the changed range.)
    const next = yText.toString();
    if (entry.area.value === next) return;
    const before = entry.area.selectionStart;
    const after = entry.area.selectionEnd;
    const delta = event.changes?.delta || [];
    const [newBefore, newAfter] = adjustCaretAcrossDelta(before, after, delta);
    entry.area.value = next;
    try { entry.area.setSelectionRange(newBefore, newAfter); } catch {}
    session.lastSnapshot = next;
  };

  entry.area.addEventListener('input', onInput);
  yText.observe(onObserve);

  const teardownOverlay = installCursorOverlay(entry, awareness);

  const handlers = { onInput, onObserve };
  session = {
    slug, ydoc, yText, awareness,
    transport: null,
    lastSnapshot: entry.area.value,
    memberCount: 1,
    leaving: false,
    handlers,
    teardownOverlay,
    hooks,
  };

  session.transport = await joinSession({
    slug, appId: APP_ID, ydoc, awareness,
    hooks: {
      onMembersChange: (count) => {
        if (!session) return;
        session.memberCount = count;
        if (typeof hooks.onMembersChange === 'function') {
          try { hooks.onMembersChange(count); } catch {}
        }
      },
      onTeardown: () => {
        // Guard: if stopSharing already kicked off leaveSession, skip to
        // prevent double-firing onStop (Bug 1).
        if (!session || session.leaving) return;
        if (sharedEntry) {
          leaveSession().then(() => {
            if (typeof hooks.onStop === 'function') { try { hooks.onStop(); } catch {} }
          });
        }
      },
    },
  });
}

async function leaveSession() {
  if (!session || session.leaving) return;
  session.leaving = true;
  const { ydoc, awareness, handlers } = session;
  try { sharedEntry?.area.removeEventListener('input', handlers.onInput); } catch {}
  try { session.yText.unobserve(handlers.onObserve); } catch {}
  try { session.teardownOverlay?.(); } catch {}
  try { await session.transport.leave(); } catch {}
  try { awareness.destroy(); } catch {}
  try { ydoc.destroy(); } catch {}
  session = null;
  sharedEntry = null;
}

// Apply the minimal diff between prev and next to yText. Walks from
// both ends to find the common prefix + suffix.
function diffApply(yText, prev, next) {
  if (prev === next) return;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length, endNext = next.length;
  while (endPrev > start && endNext > start
         && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--; endNext--;
  }
  const delLen = endPrev - start;
  const insStr = next.slice(start, endNext);
  yText.doc.transact(() => {
    if (delLen > 0) yText.delete(start, delLen);
    if (insStr) yText.insert(start, insStr);
  }, 'local');
}

// Walk a Y.Text delta event and adjust [selStart, selEnd] so the local
// caret tracks remote edits. Delta ops: { retain }, { insert: <str> }, { delete: <n> }
function adjustCaretAcrossDelta(selStart, selEnd, delta) {
  let pos = 0;
  let newStart = selStart, newEnd = selEnd;
  for (const op of delta) {
    if (op.retain != null) {
      pos += op.retain;
    } else if (op.insert != null) {
      const insLen = typeof op.insert === 'string' ? op.insert.length : 1;
      if (pos <= newStart) newStart += insLen;
      if (pos <= newEnd) newEnd += insLen;
      pos += insLen;
    } else if (op.delete != null) {
      const delLen = op.delete;
      // Caret strictly before deletion → unchanged
      // Caret inside or after deletion → shift / clamp
      if (newStart > pos) newStart = Math.max(pos, newStart - delLen);
      if (newEnd > pos)   newEnd   = Math.max(pos, newEnd   - delLen);
      // pos stays the same (we don't advance over deleted content)
    }
  }
  return [newStart, newEnd];
}

// Re-arm awareness if network state changes during a session. The
// y-session shim tears the room down on network drop and fires
// onTeardown — which lands at leaveSession() via beginSession's hook
// — so this listener mostly handles the symmetric case (network was
// already offline and just came back; the user has to re-share). No
// auto-rejoin in v1.
networkState.on((next, prev) => {
  if (prev === undefined) return;
  if (prev === 'online' && next !== 'online' && sharedEntry) {
    leaveSession();
  }
});
