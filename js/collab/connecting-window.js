// Shared "Connecting…" utility window shown while a peer joins a session.
// A joining user sees a small status popover instead of a blank document
// window during the Yjs handshake — the app reveals its real window only
// once the host is reached. Used by Text + Paint (and any future
// shareable app) so the join experience is consistent.
//
//   const conn = await openConnectingWindow({ app: 'text', slug, onCancel });
//   // …start the peer session…
//   conn.close();                 // connected — caller reveals the window
//   conn.fail('No host found.');  // handshake gave up — show error + Close
//
// Compact utility cb-window (no taskbar button, no minimize/maximize/
// resize) — same chrome convention as the old per-app share dialogs.
// Styling lives in css/cb-connecting.css.

import { mountWindow } from '../app-mount.js';
import { closeWindow } from '../window-actions.js';

/**
 * @param {{ app: string, slug?: string, onCancel?: () => void }} opts
 * @returns {Promise<{ close: () => void, fail: (message?: string) => void }>}
 */
export async function openConnectingWindow({ app, slug, onCancel } = {}) {
  const root = document.createElement('div');
  root.className = 'cb-connecting';

  const bar = document.createElement('progress'); // no value → indeterminate
  const msg = document.createElement('div');
  msg.className = 'cb-connecting-msg';
  msg.textContent = slug ? `Connecting to “${slug}”…` : 'Connecting…';
  const actions = document.createElement('div');
  actions.className = 'cb-connecting-actions';
  const btn = document.createElement('button');
  btn.textContent = 'Cancel';
  actions.appendChild(btn);
  root.append(bar, msg, actions);

  const win = await mountWindow({
    app,
    title: 'Connecting',
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    width: 300,
    height: 150,
    body: root,
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { closeWindow(win); } catch {}
  };

  btn.addEventListener('click', () => {
    // After a failure the button is a plain "Close"; only the live
    // "Cancel" should abort the join.
    const aborting = !root.classList.contains('is-failed');
    close();
    if (aborting) { try { onCancel?.(); } catch {} }
  });
  win.setKeyHandler?.((e) => {
    if (e.key === 'Escape') { btn.click(); return true; }
    return false;
  });

  return {
    close,
    fail(message) {
      if (closed) return;
      root.classList.add('is-failed');
      bar.hidden = true;
      msg.textContent = message || 'Couldn’t connect.';
      btn.textContent = 'Close';
    },
  };
}
