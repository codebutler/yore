// Shared "share info" dialog for collaborative apps (Text, Paint, …).
//
// A small square utility window, toggled from the cb-share-status chip in
// the statusbar. It shows who's connected, a Copy-link button (puts the
// portable web link on the clipboard — the raw link is never shown), and
// a Stop-sharing / Leave button. One controller per share session:
//
//   const info = makeShareInfo({ app: 'text', role: 'host', link, onStop });
//   info.open();                 // host auto-opens on Share
//   chip.addEventListener('click', () => info.toggle());
//   // on every status update:
//   info.update(participants);   // [{ name, role, isSelf }]
//   // when the session ends:
//   info.close();
//
// The window is mounted once and shown/hidden on toggle (no leak). Its ×
// button and Escape hide it — same as toggling the chip — so it can be
// reopened from the statusbar; only the session ending tears it down.

import { mountWindow } from '../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../window-actions.js';
import { copyText } from '../clipboard.js';

/**
 * @param {{ app: string, role: 'host'|'peer', link: string, onStop?: () => void }} opts
 */
export function makeShareInfo({ app, role, link, onStop }) {
  let win = null;
  let listEl = null;
  let shown = false;
  let opening = false;
  let participants = [];

  function renderList() {
    if (!listEl) return;
    const badge = (text) => {
      const b = document.createElement('span');
      b.className = 'cb-shareinfo-badge';
      b.textContent = text;
      return b;
    };
    const frag = document.createDocumentFragment();
    for (const p of participants) {
      const li = document.createElement('li');
      li.className = 'cb-shareinfo-person';
      const name = document.createElement('span');
      name.className = 'cb-shareinfo-name';
      name.textContent = p.name;
      li.appendChild(name);
      if (p.role === 'host') li.appendChild(badge('host'));
      if (p.isSelf) li.appendChild(badge('you'));
      frag.appendChild(li);
    }
    listEl.replaceChildren(frag);
  }

  async function mount() {
    const root = document.createElement('div');
    root.className = 'cb-shareinfo';

    const heading = document.createElement('div');
    heading.className = 'cb-shareinfo-heading';
    heading.textContent = role === 'host'
      ? 'Anyone with the link can join while you’re sharing.'
      : 'You’re connected to a shared session.';

    listEl = document.createElement('ul');
    listEl.className = 'cb-shareinfo-list';

    const actions = document.createElement('div');
    actions.className = 'cb-shareinfo-actions';
    const copyBtn = document.createElement('button');
    copyBtn.textContent = 'Copy link';
    const stopBtn = document.createElement('button');
    stopBtn.className = 'cb-shareinfo-stop';
    stopBtn.textContent = role === 'host' ? 'Stop sharing' : 'Leave';
    actions.append(copyBtn, stopBtn);

    root.append(heading, listEl, actions);
    renderList();

    win = await mountWindow({
      app, title: 'Share', utility: true,
      noMinimize: true, noMaximize: true, noResize: true, noTaskButton: true,
      width: 260, height: 260, body: root,
      // The × hides (like toggling the chip), it doesn't end the session —
      // reopen from the statusbar. Real teardown happens in close().
      onClose: () => hide(),
    });
    shown = true;
    let copiedTimer = null;
    copyBtn.addEventListener('click', () => {
      copyText(link);
      copyBtn.textContent = 'Copied!';
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { copyBtn.textContent = 'Copy link'; copiedTimer = null; }, 1200);
    });
    stopBtn.addEventListener('click', () => { hide(); try { onStop?.(); } catch (e) { console.error('[share-info] onStop threw:', e); } });
    win.setKeyHandler?.((e) => { if (e.key === 'Escape') { hide(); return true; } return false; });
  }

  function hide() { if (win && shown) { hideWindowGroup(win); shown = false; } }

  async function open() {
    if (opening) return;
    if (!win) { opening = true; try { await mount(); } finally { opening = false; } return; }
    if (!shown) { showWindowGroup(win); shown = true; }
  }

  return {
    open,
    async toggle() { if (shown) hide(); else await open(); },
    update(next) { participants = next || []; renderList(); },
    close() {
      const w = win;
      win = null; listEl = null; shown = false;
      // Definitive teardown — bypass the hide-only × handler and remove
      // the window outright so dialogs don't accumulate across sessions.
      if (w) { try { w.remove(); } catch {} }
    },
    get isOpen() { return shown; },
  };
}
