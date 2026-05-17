// Blue Screen of Death for uncaught exceptions. Hooks the global `error`
// and `unhandledrejection` events. First fault wins — subsequent faults are
// swallowed so a recursive blow-up doesn't strobe the screen. Dismiss with
// any key; dismissal reloads the page (classic NT behavior). Mouse clicks
// don't dismiss so the stack trace stays selectable for copying.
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

  const code = `0x${(Math.floor(Math.random() * 0xFFFFFFFF))
    .toString(16).toUpperCase().padStart(8, '0')}`;
  const param = (Math.random() * 0xFFFF | 0).toString(16).toUpperCase().padStart(4, '0');

  const root = el('div');
  root.id = 'bsod';
  root.tabIndex = -1;

  const inner = el('div', 'bsod-inner');
  inner.appendChild(el('div', 'bsod-header', 'PC'));

  inner.appendChild(el('p', null,
    'A problem has been detected and the desktop has been shut down to ' +
    'prevent damage to your computer.'));

  inner.appendChild(el('p', 'bsod-stop', name.toUpperCase()));

  inner.appendChild(el('p', null,
    "If this is the first time you've seen this Stop error screen, " +
    'restart your computer. If this screen appears again, follow ' +
    'these steps:'));

  inner.appendChild(el('p', 'bsod-steps',
`Check to make sure any new hardware or software is properly installed.
If this is a new installation, ask your hardware or software manufacturer
for any updates you might need.

If problems continue, disable or remove any newly installed hardware
or software. Disable BIOS memory options such as caching or shadowing.
If you need to use Safe Mode to remove or disable components, restart
your computer, press F8 to select Advanced Startup Options, and then
select Safe Mode.`));

  inner.appendChild(el('p', null, 'Technical information:'));

  const stopLines = [
    `*** STOP: ${code} (0x${param}, 0x0000, 0x0000, 0x0000)`,
    `*** ${message}`,
  ];
  if (source) stopLines.push(`*** ${source}`);
  inner.appendChild(el('p', 'bsod-stop', stopLines.join('\n')));

  if (stack) inner.appendChild(el('pre', 'bsod-stack', stack));

  inner.appendChild(el('p', 'bsod-prompt', 'Press any key to continue _'));

  root.appendChild(inner);
  document.body.appendChild(root);
  root.focus();

  const dismiss = () => {
    root.remove();
    shown = false;
    location.reload();
  };

  root.addEventListener('keydown', dismiss);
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
