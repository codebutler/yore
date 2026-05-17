// Start dialog — shown when a document-style app is launched with no
// path argument (e.g. Start menu / dock click). Lists recent files in
// the app's working folder and offers explicit New / Open actions, so
// launching no longer drops the user into a single perma-"Untitled".
//
// Resolves to a VFS path to open, or null if cancelled (in which case
// no window should open). Each app calls this from inside its show()
// before the mount path.
//
// Built directly on cb-dialog DOM (mirroring js/dialog.js's openDialog)
// rather than customDialog, because row clicks need to dismiss the
// dialog with a specific value — and customDialog's contract is only
// ok/cancel. Reuses .cb-dialog-backdrop / .cb-dialog classes so it
// inherits backdrop styling, animation, and Escape behavior.

import { list as vfsList, mkdir as vfsMkdir } from './vfs/index.js';
import { createFile } from './file-creator.js';
import { pickPath } from './file-picker.js';
import { pushHandler } from './keyboard.js';

const MAX_RECENTS = 12;

/**
 * @param {{
 *   appLabel: string,
 *   folderPath: string,
 *   fileType?: string,
 *   createSpec: any,
 * }} opts
 * @returns {Promise<string | null>}
 */
export async function openStartDialog({ appLabel, folderPath, fileType, createSpec }) {
  // Lazily mkdir -p the working folder so "New" works on a first-ever
  // launch where neither the file nor the folder exists yet.
  await mkdirp(folderPath);
  const recents = await listRecents(folderPath, fileType);

  return new Promise((resolve) => {
    let done = false;

    const root = document.createElement('div');
    root.className = 'cb-dialog-backdrop';

    const box = document.createElement('div');
    box.className = 'cb-dialog cb-start-dialog';

    const tb = document.createElement('div');
    tb.className = 'cb-dialog-titlebar';
    const tbTitle = document.createElement('span');
    tbTitle.className = 'cb-title';
    tbTitle.textContent = appLabel.toUpperCase();
    tb.appendChild(tbTitle);
    box.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body';

    const heading = document.createElement('div');
    heading.className = 'cb-start-heading';
    heading.textContent = 'Recent';
    body.appendChild(heading);

    const list = document.createElement('div');
    list.className = 'cb-start-list';
    if (recents.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cb-start-empty';
      empty.textContent = 'No recent files. Create one to get started.';
      list.appendChild(empty);
    } else {
      for (const r of recents) {
        const row = document.createElement('button');
        row.className = 'cb-start-row';
        row.type = 'button';

        const name = document.createElement('span');
        name.className = 'cb-start-name';
        name.textContent = r.name;
        row.appendChild(name);

        const when = document.createElement('span');
        when.className = 'cb-start-when';
        when.textContent = formatRelative(r.modifiedAt);
        row.appendChild(when);

        row.addEventListener('click', () => dismiss(r.path));
        list.appendChild(row);
      }
    }
    body.appendChild(list);

    const actions = document.createElement('div');
    actions.className = 'cb-start-actions';

    const newBtn = document.createElement('button');
    newBtn.className = 'cb-start-action primary';
    newBtn.type = 'button';
    newBtn.textContent = `New ${createSpec.label}`;
    newBtn.addEventListener('click', async () => {
      try {
        const path = await createFile(createSpec, folderPath);
        dismiss(path);
      } catch (err) {
        console.error('[start-dialog] create failed:', err);
      }
    });
    actions.appendChild(newBtn);

    const openBtn = document.createElement('button');
    openBtn.className = 'cb-start-action';
    openBtn.type = 'button';
    openBtn.textContent = 'Open from disk…';
    openBtn.addEventListener('click', async () => {
      // pickPath opens its own dialog. Our dialog stays mounted under
      // the picker; when the picker resolves we either dismiss with
      // the picked path or keep our dialog open for another choice.
      const path = await pickPath({
        title: `Open in ${appLabel}`,
        mode: 'file',
        startPath: folderPath,
      });
      if (path) dismiss(path);
    });
    actions.appendChild(openBtn);

    body.appendChild(actions);
    box.appendChild(body);

    const btns = document.createElement('div');
    btns.className = 'cb-dialog-buttons';
    const cancel = document.createElement('button');
    cancel.className = 'cb-dialog-btn';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dismiss(null));
    btns.appendChild(cancel);
    box.appendChild(btns);

    root.appendChild(box);
    document.body.appendChild(root);
    requestAnimationFrame(() => {
      root.classList.add('open');
      newBtn.focus();
    });

    root.addEventListener('mousedown', (e) => {
      if (e.target === root) dismiss(null);
    });

    const keyUnreg = pushHandler('cb-start-dialog', (e) => {
      if (e.key === 'Escape') { dismiss(null); return true; }
      return false;
    });

    function dismiss(value) {
      if (done) return;
      done = true;
      keyUnreg();
      root.classList.add('closing');
      setTimeout(() => root.remove(), 140);
      resolve(value);
    }
  });
}

async function mkdirp(folderPath) {
  const parts = folderPath.split('/').filter(Boolean);
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    if (cur === '/Home') continue;
    try { await vfsMkdir(cur); }
    catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') {
        // Read-only / unreachable mount — let the list/create paths
        // surface a clearer error than mkdir.
        return;
      }
    }
  }
}

async function listRecents(folderPath, fileType) {
  let items;
  try { items = await vfsList(folderPath); }
  catch { items = []; }
  const filtered = items.filter((it) => {
    if (it.type === 'folder') return false;
    if (fileType && it.type !== fileType) return false;
    return true;
  });
  filtered.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
  return filtered.slice(0, MAX_RECENTS);
}

function formatRelative(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}
