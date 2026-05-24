// Shared "Connecting…" utility window shown while a peer joins a session.
// A joining user sees a small status popover instead of a blank document
// window during the Yjs handshake — the app reveals its real window only
// once the host is reached. Used by Text + Paint (and any future
// shareable app) so the join experience is consistent.
//
//   const conn = await openConnectingWindow({ app: 'text', onCancel });
//   // …start the peer session…
//   conn.close();                 // connected — caller reveals the window
//   conn.fail('No host found.');  // handshake gave up — show error + Close
//
// The titlebar carries the "Connecting…" label, so the body is just the
// animated progress bar + Cancel (no duplicate text). On failure the body
// shows the error and the titlebar switches to "Couldn't connect".
// Styling lives in css/cb-connecting.css.

import { mountWindow } from '../app-mount.js';
import { closeWindow } from '../window-actions.js';

/**
 * @param {{ app: string, onCancel?: () => void }} opts
 * @returns {Promise<{ close: () => void, fail: (message?: string) => void }>}
 */
export async function openConnectingWindow({ app, onCancel } = {}) {
  const root = document.createElement('div');
  root.className = 'cb-connecting';

  const bar = document.createElement('progress'); // no value → indeterminate
  const msg = document.createElement('div');
  msg.className = 'cb-connecting-msg';
  msg.hidden = true; // only shown on failure
  const actions = document.createElement('div');
  actions.className = 'cb-connecting-actions';
  const btn = document.createElement('button');
  btn.textContent = 'Cancel';
  actions.appendChild(btn);
  root.append(bar, msg, actions);

  const win = await mountWindow({
    app,
    title: 'Connecting…',
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    width: 280,
    height: 120,
    body: root,
  });

  const setTitle = (t) => {
    win.setAttribute('label', t);
    const el = win.querySelector('.cb-title-label');
    if (el?.firstChild) el.firstChild.nodeValue = t;
  };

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
      msg.hidden = false;
      msg.textContent = message || 'Couldn’t connect.';
      btn.textContent = 'Close';
      setTitle('Couldn’t connect');
    },
  };
}
