// Shared share/join dialogs for collaborative apps (Text, Paint, …).
// One slug-entry dialog implementation so the host "Share…" and peer
// "Join…" flows look and behave identically everywhere. Built on the
// OS prompt dialog (js/dialog.js) rather than per-app utility windows.
//
//   const slug = await promptShareSlug(lastSlug); // host
//   const slug = await promptJoinSlug();          // peer
//   if (!slug) return; // cancelled or empty
//
// Both resolve to a sanitized slug (lowercase, hyphenated, alphanumeric)
// or null when the user cancels / leaves it empty. The slug feeds
// straight into a Trystero room name, so anything exotic is normalized
// away here.

import { promptDialog } from '../dialog.js';
import { mountWindow } from '../app-mount.js';
import { closeWindow } from '../window-actions.js';
import { copyText } from '../clipboard.js';

// Lowercase, hyphen-separated, alphanumerics only. Shared by every
// caller so the same input always lands in the same room.
export function sanitizeSlug(raw) {
  return String(raw || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Host flow: pick a session name others can join. Pre-fills with the
// last name typed (per-window memory lives in the app).
export async function promptShareSlug(defaultValue = '') {
  const v = await promptDialog(
    'Pick a name others can use to join. Lowercase letters, numbers, and hyphens.',
    { title: 'Share', defaultValue, placeholder: 'e.g. design-sync', okLabel: 'Share', trim: true },
  );
  if (v == null) return null;
  return sanitizeSlug(v) || null;
}

// Peer flow: enter an existing session name to join.
export async function promptJoinSlug() {
  const v = await promptDialog(
    'Enter the session name to join.',
    { title: 'Join', placeholder: 'e.g. design-sync', okLabel: 'Join', trim: true },
  );
  if (v == null) return null;
  return sanitizeSlug(v) || null;
}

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
