// System alert / confirm dialogs. Drop-in replacement for window.alert
// and window.confirm with the same return contract (alert resolves to
// void; confirm resolves to boolean), styled to match the rest of the
// chrome. Enter accepts, Escape cancels (or accepts for alert), click
// on the backdrop cancels.
//
//   await alertDialog('Disk full', { title: 'Error' });
//   const ok = await confirmDialog('Discard changes?');
//
// Built on top of one shared mount point — only one dialog can be open
// at a time. A second open() resolves the previous one as cancelled.

import { pushHandler } from './keyboard.js';

let activeReject = null;
let activeRoot = null;
let activeKeyUnregister = null;

function teardown(result, resolve) {
  if (activeKeyUnregister) { activeKeyUnregister(); activeKeyUnregister = null; }
  if (activeRoot) {
    activeRoot.classList.add('closing');
    const el = activeRoot;
    activeRoot = null;
    setTimeout(() => el.remove(), 140);
  }
  activeReject = null;
  resolve(result);
}

function openDialog({ title, message, okLabel, cancelLabel, mode }) {
  // Cancel any previous dialog so we never stack.
  if (activeReject) activeReject();

  return new Promise((resolve) => {
    const cancelValue = mode === 'confirm' ? false : undefined;
    const okValue     = mode === 'confirm' ? true  : undefined;

    const root = document.createElement('div');
    root.className = 'cb-dialog-backdrop';
    activeRoot = root;
    activeReject = () => teardown(cancelValue, resolve);

    const box = document.createElement('div');
    box.className = 'cb-dialog';

    const tb = document.createElement('div');
    tb.className = 'cb-dialog-titlebar';
    tb.textContent = (title || (mode === 'confirm' ? 'Confirm' : 'Alert')).toUpperCase();
    box.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body';
    body.textContent = message || '';
    box.appendChild(body);

    const btns = document.createElement('div');
    btns.className = 'cb-dialog-buttons';
    if (mode === 'confirm') {
      const cancel = document.createElement('button');
      cancel.className = 'cb-dialog-btn';
      cancel.textContent = cancelLabel || 'Cancel';
      cancel.addEventListener('click', () => teardown(false, resolve));
      btns.appendChild(cancel);
    }
    const ok = document.createElement('button');
    ok.className = 'cb-dialog-btn primary';
    ok.textContent = okLabel || 'OK';
    ok.addEventListener('click', () => teardown(okValue, resolve));
    btns.appendChild(ok);
    box.appendChild(btns);

    root.appendChild(box);
    document.body.appendChild(root);
    // Focus the primary action so Enter / Space work out of the box.
    requestAnimationFrame(() => {
      root.classList.add('open');
      ok.focus();
    });

    // Click on the backdrop (not the box) → cancel.
    root.addEventListener('mousedown', (e) => {
      if (e.target === root) teardown(cancelValue, resolve);
    });

    // Keyboard: Escape cancels (or, for alert, accepts since there's
    // no real "cancel"); Enter accepts.
    activeKeyUnregister = pushHandler('cb-dialog', (e) => {
      if (e.key === 'Escape') {
        teardown(cancelValue, resolve);
        return true;
      }
      if (e.key === 'Enter') {
        teardown(okValue, resolve);
        return true;
      }
      return false;
    });
  });
}

export function alertDialog(message, opts = {}) {
  return openDialog({ ...opts, message, mode: 'alert' });
}

export function confirmDialog(message, opts = {}) {
  return openDialog({ ...opts, message, mode: 'confirm' });
}
