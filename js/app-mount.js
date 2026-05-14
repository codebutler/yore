// mountApp(manifest) — creates a <cb-window> from JS and inserts it into
// the desktop. Replaces the per-app <cb-window> blocks that used to live
// in index.html: apps now own their own markup top-to-bottom.
//
// Manifest fields mirror the old HTML attributes:
//   title         — window title (required)
//   label         — optional title-bar label override
//   labelSuffix   — optional " / ARCHIVE"-style suffix
//   minId         — id for the matching dock icon (default: derived from title)
//   minimized     — start minimized (boolean)
//   noResize      — suppress the resize handle (boolean)
//   resizeY       — y-axis-only resize handle (boolean)
//   group         — group name (for clustered windows like the Player trio)
//   groupLead     — mark as the lead of a group (boolean)
//   body          — Node or () => Node — the window body. Required.
//
// Returns the mounted cb-window element. Apps typically capture it to call
// .setKeyHandler(...) or to query for inner elements.

import './components/cb-window.js';

function setAttr(el, name, value) {
  if (value == null || value === false || value === '') return;
  if (value === true) el.setAttribute(name, '');
  else el.setAttribute(name, value);
}

export async function mountApp(manifest) {
  const win = document.createElement('cb-window');
  setAttr(win, 'title', manifest.title);
  setAttr(win, 'label', manifest.label);
  setAttr(win, 'label-suffix', manifest.labelSuffix);
  setAttr(win, 'min-id', manifest.minId);
  setAttr(win, 'minimized', manifest.minimized);
  setAttr(win, 'no-resize', manifest.noResize);
  setAttr(win, 'resize-y', manifest.resizeY);
  setAttr(win, 'group', manifest.group);
  setAttr(win, 'group-lead', manifest.groupLead);

  // Resolve the body before connecting to the DOM so cb-window's
  // connectedCallback sees the children and wraps them in a <cb-body>.
  // body can be: a Node, an array of Nodes, a function returning either,
  // or a Promise of either (template loaders are async).
  let bodyNode = typeof manifest.body === 'function' ? manifest.body() : manifest.body;
  if (bodyNode && typeof bodyNode.then === 'function') bodyNode = await bodyNode;
  if (Array.isArray(bodyNode)) {
    for (const n of bodyNode) if (n) win.appendChild(n);
  } else if (bodyNode) {
    win.appendChild(bodyNode);
  }

  const host = document.getElementById('content');
  if (!host) throw new Error('mountApp: #content not found');
  host.appendChild(win);
  return win;
}
