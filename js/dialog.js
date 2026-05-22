// System alert / confirm / custom dialogs. Drop-in replacements for
// window.alert and window.confirm with the same return contract (alert
// resolves to void; confirm resolves to boolean), styled to match the
// rest of the chrome. Enter accepts, Escape cancels (or accepts for
// alert), click on the backdrop cancels.
//
//   await alertDialog('Disk full', { title: 'Error' });
//   const ok = await confirmDialog('Discard changes?');
//   const ok = await customDialog({ title: 'Pick one', body: someNode });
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

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any, cancelLabel?: any, mode?: any }} opts
 */
function openDialog({ title, message, body: bodyNode, okLabel, cancelLabel, mode }) {
  // Cancel any previous dialog so we never stack.
  if (activeReject) activeReject();

  return new Promise((resolve) => {
    const cancelValue = (mode === 'confirm' || mode === 'custom') ? false : undefined;
    const okValue     = (mode === 'confirm' || mode === 'custom') ? true  : undefined;

    const root = document.createElement('div');
    root.className = 'cb-dialog-backdrop';
    activeRoot = root;
    activeReject = () => teardown(cancelValue, resolve);

    const box = document.createElement('div');
    box.className = 'cb-dialog';

    const tb = document.createElement('div');
    tb.className = 'cb-dialog-titlebar';
    const defaultTitle = mode === 'confirm' ? 'Confirm' : mode === 'custom' ? '' : 'Alert';
    const tbTitle = document.createElement('span');
    tbTitle.className = 'cb-title';
    // Casing kept natural in source — CSS uppercases for chrome.
    tbTitle.textContent = title || defaultTitle;
    tb.appendChild(tbTitle);
    // Close X is appended unconditionally; CSS hides it off-mobile, where
    // Esc / backdrop click already dismiss. On mobile (fullscreen
    // dialogs) the X is the primary dismissal.
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cb-dialog-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', () => teardown(cancelValue, resolve));
    tb.appendChild(closeBtn);
    box.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body cb-selectable';
    if (bodyNode) body.appendChild(bodyNode);
    else          body.textContent = message || '';
    box.appendChild(body);

    const btns = document.createElement('div');
    btns.className = 'cb-actions cb-dialog-buttons';
    if (mode === 'confirm' || mode === 'custom') {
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

// customDialog — like confirmDialog but accepts a DOM Node as the body
// instead of plain text. Returns true on OK, false on Cancel/Escape/
// backdrop. Use for pickers, forms, anything that needs richer markup
// than a text message.
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any }} [opts]
 */
export function customDialog({ title, body, okLabel, cancelLabel } = {}) {
  return openDialog({ title, body, okLabel, cancelLabel, mode: 'custom' });
}

// promptDialog — single-line text input. Drop-in replacement for
// window.prompt. Resolves to the entered string (trimmed by default)
// on OK, or null on Cancel/Escape/backdrop — matching prompt()'s
// contract.
//
//   const name = await promptDialog('New name:', { defaultValue: current });
//   if (name == null) return; // cancelled
//
/**
 * @param {string} message
 * @param {{ title?: string, defaultValue?: string, placeholder?: string,
 *           okLabel?: string, cancelLabel?: string, trim?: boolean }} [opts]
 * @returns {Promise<string | null>}
 */
export async function promptDialog(message, opts = {}) {
  const body = document.createElement('div');
  body.className = 'cb-prompt-body';
  if (message) {
    const label = document.createElement('div');
    label.className = 'cb-prompt-label';
    label.textContent = message;
    body.appendChild(label);
  }
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'cb-input-flat';
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.defaultValue != null) input.value = String(opts.defaultValue);
  input.style.width = '100%';
  input.style.boxSizing = 'border-box';
  body.appendChild(input);
  // Enter inside the input should accept the dialog. The dialog's own
  // Enter handler does this, but only if the input doesn't intercept it.
  setTimeout(() => { input.focus(); input.select(); }, 0);
  const ok = await customDialog({
    title: opts.title, body,
    okLabel: opts.okLabel, cancelLabel: opts.cancelLabel,
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.value : input.value.trim();
  return value;
}
