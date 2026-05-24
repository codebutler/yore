// Shared share dialogs for collaborative apps (Text, Paint, …).
// Provides the invite-link dialog used after a session is created.

import { mountWindow } from '../app-mount.js';
import { closeWindow } from '../window-actions.js';
import { copyText } from '../clipboard.js';

// Show the invite link with a Copy button. `internalUrl` is the canonical
// internal URL (e.g. "text:join?s=…&k=…"); Copy puts the portable web link
// on the system clipboard (copyText wraps it). Informational — closing it
// does not stop hosting. The owning app id is the URL's scheme.
export async function showInviteDialog(internalUrl) {
  const app = internalUrl.slice(0, Math.max(0, internalUrl.indexOf(':'))) || 'text';
  const root = document.createElement('div');
  root.className = 'cb-invite-dialog';
  const hint = document.createElement('p');
  hint.className = 'cb-invite-hint';
  hint.textContent = "Send this link to invite people. Anyone with it can join while you’re sharing.";
  const field = document.createElement('input');
  field.type = 'text';
  field.readOnly = true;
  field.className = 'cb-invite-link';
  field.value = internalUrl;
  const actions = document.createElement('div');
  actions.className = 'cb-invite-actions';
  const copyBtn = document.createElement('button');
  copyBtn.textContent = 'Copy link';
  const doneBtn = document.createElement('button');
  doneBtn.textContent = 'Done';
  actions.append(copyBtn, doneBtn);
  root.append(hint, field, actions);

  const win = await mountWindow({
    app, title: 'Share', utility: true,
    noMinimize: true, noMaximize: true, noTaskButton: true, noResize: true,
    width: 380, height: 180, body: root,
  });
  const close = () => { try { closeWindow(win); } catch {} };
  copyBtn.addEventListener('click', () => { copyText(internalUrl); field.focus(); field.select(); });
  doneBtn.addEventListener('click', close);
  win.setKeyHandler?.((e) => { if (e.key === 'Escape') { close(); return true; } return false; });
  setTimeout(() => { field.focus(); field.select(); }, 40);
}
