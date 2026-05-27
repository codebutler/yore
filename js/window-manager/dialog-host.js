// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

// hostModal(win, { onDismiss }) — wrap an already-built cb-window in a modal
// <dialog>, show it, and return a teardown fn. onDismiss fires for Esc /
// backdrop-click (the user-initiated cancel paths); the caller decides what
// value that resolves to and then calls teardown().
export function hostModal(win, { onDismiss } = {}) {
  const host = document.createElement('dialog');
  host.className = 'cb-modal-host';
  host.appendChild(win);
  document.body.appendChild(host);
  host.showModal();
  requestAnimationFrame(() => host.classList.add('open'));

  // Native Esc fires `cancel`; prevent the default close so our animated
  // teardown owns it, then route to onDismiss.
  const onCancel = (e) => { e.preventDefault(); onDismiss?.(); };
  host.addEventListener('cancel', onCancel);
  // Backdrop click: the click lands on the <dialog> itself (content is the
  // cb-window child), mirroring the old full-screen dialog behavior.
  const onDown = (e) => { if (e.target === host) onDismiss?.(); };
  host.addEventListener('mousedown', onDown);

  return function teardownModal() {
    host.removeEventListener('cancel', onCancel);
    host.removeEventListener('mousedown', onDown);
    host.classList.add('closing');
    setTimeout(() => {
      try { if (host.open) host.close(); } catch {}
      host.remove();
    }, 140);
  };
}
