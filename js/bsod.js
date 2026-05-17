// Blue Screen of Death for uncaught exceptions. Hooks the global `error`
// and `unhandledrejection` events. First fault wins — subsequent faults are
// swallowed so a recursive blow-up doesn't strobe the screen. Dismiss with
// ESC; dismissal reloads the page (classic NT behavior). Other keys and
// mouse clicks don't dismiss so the stack trace stays selectable for copying.
//
// The screen is intentionally outside the theme — solid NT blue regardless
// of light/dark mode. Sits above everything (saver + lock included) at a
// dedicated z-index so it's visible even mid-screensaver.

let shown = false;

function fileLine(filename, lineno, colno) {
  if (!filename) return '';
  const short = filename.replace(location.origin + '/', '');
  const pos = lineno ? `:${lineno}${colno ? ':' + colno : ''}` : '';
  return short + pos;
}

function format(err, source) {
  const name = err?.name || 'Error';
  const message = err?.message || String(err ?? 'Unknown error');
  const stack = err?.stack || '';
  // Strip "ErrorName: message" prefix the engine prepends to .stack so we
  // don't repeat it under the headline.
  const cleanStack = stack.startsWith(name)
    ? stack.split('\n').slice(1).join('\n')
    : stack;
  return { name, message, stack: cleanStack, source };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function bsod({ name, message, stack, source }) {
  if (shown) return;
  shown = true;

  const root = el('div');
  root.id = 'bsod';
  root.tabIndex = -1;

  const inner = el('div', 'bsod-inner');
  inner.appendChild(el('div', 'bsod-header', 'PC'));

  inner.appendChild(el('p', null,
    'A problem has been detected and the desktop has been shut down to ' +
    'prevent damage to your computer.'));

  inner.appendChild(el('p', 'bsod-stop', name.toUpperCase()));

  const stopLines = [`*** ${message}`];
  if (source) stopLines.push(`*** ${source}`);
  inner.appendChild(el('p', 'bsod-stop', stopLines.join('\n')));

  if (stack) inner.appendChild(el('pre', 'bsod-stack', stack));

  inner.appendChild(el('p', 'bsod-prompt', 'Press ESC to continue _'));

  root.appendChild(inner);
  document.body.appendChild(root);
  root.focus();

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    root.remove();
    shown = false;
    location.reload();
  });
}

window.addEventListener('error', (e) => {
  try {
    bsod(format(e.error || new Error(e.message || 'Script error'),
                fileLine(e.filename, e.lineno, e.colno)));
  } catch { /* never let the screen-of-death itself blow up */ }
});

window.addEventListener('unhandledrejection', (e) => {
  try {
    const r = e.reason;
    const err = (r instanceof Error) ? r : new Error(String(r ?? 'Unhandled rejection'));
    bsod(format(err, 'unhandled promise rejection'));
  } catch { /* ditto */ }
});

// Manual trigger for testing. From DevTools: __bsod() or __bsod('boom').
window.__bsod = (msg = 'Manually triggered BSOD') => {
  bsod(format(new Error(msg), 'console.__bsod()'));
};
