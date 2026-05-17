// Write — rich-text word processor. One window per open file path,
// keyed by VFS inode id (survives renames via followById). Saves are
// debounced like Notes; HTML body is stored verbatim in the VFS entry.
//
// Toolbar wiring and FancyText insertion land in later steps; this file
// is the scaffolding that boots a window, loads body content, and
// honors the read-only banner.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { stat as vfsStat, readById, writeById, write as vfsWrite, mkdir as vfsMkdir, isWritablePath } from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';

const DEFAULT_PATH = '/Home/Documents/Write/Untitled.doc';
const SAVE_DEBOUNCE_MS = 400;

// Map<id, { win, editor, status, banner, saveTimer, id, path, writable, mountPromise }>.
// id is the stable inode; path is display-only and updated via followById.
const writeWindows = new Map();

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  for (const entry of writeWindows.values()) {
    if (entry.win && isWinVisible(entry.win)) return true;
  }
  return false;
}

// show(path) — open or focus the doc at `path`. Called by launchApp with
// no args from the Start menu / dock; in that case we open the default
// Untitled scratch doc, matching the Notes scratch-note pattern.
// Lazy-creates the entry if it's missing AND writable.
export async function show(path) {
  const target = path || DEFAULT_PATH;
  let entryStat = await vfsStat(target).catch(() => null);
  if (!entryStat) {
    if (!isWritablePath(target)) {
      console.warn('[write] cannot open missing read-only file:', target);
      return;
    }
    // userFS won't auto-create parents on write — ensure the folder
    // chain exists for the default scratch path (and for any nested
    // location the user gave us).
    await ensureParentFolders(target).catch(() => null);
    const created = await vfsWrite(target, { type: 'doc', creator: 'write', body: '<p></p>' });
    entryStat = created;
  }
  const id = entryStat.id;
  const doc = await ensureWriteWindow(id, entryStat.path);
  showWindowGroup(doc.win);
  setTimeout(() => doc.editor?.focus(), 80);
}

export function hide() {
  for (const entry of writeWindows.values()) {
    if (entry.win && isWinVisible(entry.win)) {
      flushSave(entry);
      hideWindowGroup(entry.win);
    }
  }
}

async function ensureWriteWindow(id, path) {
  const existing = writeWindows.get(id);
  if (existing) return existing.mountPromise;
  const entry = { win: null, editor: null, status: null, banner: null, saveTimer: null, id, path };
  entry.mountPromise = buildWriteWindow(entry).then(() => entry);
  writeWindows.set(id, entry);
  return entry.mountPromise;
}

async function buildWriteWindow(entry) {
  entry.win = await mountApp({
    app: 'write',
    title: 'write:' + entry.id,
    label: pathLabel(entry.path).toUpperCase(),
    minimized: true,
    body: () => loadTemplate('js/apps/write/template.html', 'tpl-write'),
  });
  entry.editor   = entry.win.querySelector('#write-editor');
  entry.banner   = entry.win.querySelector('.write-banner');
  entry.status   = entry.win.querySelector('.write-status');
  entry.toolbar  = entry.win.querySelector('.write-toolbar');
  applyWritability(entry);
  await loadInto(entry);
  updateStatus(entry);
  wireToolbar(entry);
  entry.editor.addEventListener('input', () => {
    scheduleSave(entry);
    updateStatus(entry);
  });
  entry.editor.addEventListener('blur', () => flushSave(entry));
  entry.unfollow = followById(entry.id, {
    onPath: (newPath) => {
      entry.path = newPath;
      updateTitle(entry);
      applyWritability(entry);
      updateStatus(entry);
    },
    onGone: () => {
      hideWindowGroup(entry.win);
      writeWindows.delete(entry.id);
      entry.unfollow?.();
    },
  });
}

// Toolbar uses document.execCommand — deprecated but still universally
// supported, and the only zero-build option for inline rich-text editing.
// Each button keeps focus on the editor so the command runs against the
// live selection (mousedown→preventDefault prevents the click from
// stealing focus, then the click handler runs the command).
function wireToolbar(entry) {
  const tb = entry.toolbar;
  if (!tb) return;
  const editor = entry.editor;

  for (const btn of tb.querySelectorAll('.write-btn[data-cmd]')) {
    const cmd = btn.dataset.cmd;
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      editor.focus();
      document.execCommand(cmd, false, null);
      refreshActiveState(entry);
    });
  }

  const fontFamily = tb.querySelector('.write-font-family');
  fontFamily?.addEventListener('change', () => {
    editor.focus();
    document.execCommand('fontName', false, fontFamily.value);
  });

  const fontSize = tb.querySelector('.write-font-size');
  fontSize?.addEventListener('change', () => {
    editor.focus();
    document.execCommand('fontSize', false, fontSize.value);
  });

  const color = tb.querySelector('.write-color');
  color?.addEventListener('input', () => {
    editor.focus();
    document.execCommand('foreColor', false, color.value);
  });

  const ftBtn = tb.querySelector('.write-fancytext-btn');
  ftBtn?.addEventListener('click', async () => {
    // Save the current Range before the dialog steals focus.
    const sel = window.getSelection();
    const savedRange = sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)
      ? sel.getRangeAt(0).cloneRange()
      : null;
    const { openFancyTextPicker, renderFancyText } = await import('./fancytext.js');
    const result = await openFancyTextPicker({ initialText: '', initialStyle: null });
    if (!result) { editor.focus(); return; }
    const svg = renderFancyText(result.text, result.styleId);
    if (!svg) return;
    editor.focus();
    insertNodeAtRange(editor, svg, savedRange);
    scheduleSave(entry);
    updateStatus(entry);
  });

  document.addEventListener('selectionchange', () => {
    if (!editor.isConnected) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    if (!editor.contains(sel.anchorNode)) return;
    refreshActiveState(entry);
  });

  // FancyText interactions inside the editor.
  editor.addEventListener('click', (e) => {
    const ft = e.target.closest('svg.fancytext');
    clearFancyTextSelection(editor);
    if (ft) ft.classList.add('selected');
  });

  editor.addEventListener('dblclick', async (e) => {
    const ft = e.target.closest('svg.fancytext');
    if (!ft) return;
    e.preventDefault();
    const { openFancyTextPicker, renderFancyText } = await import('./fancytext.js');
    const result = await openFancyTextPicker({
      initialText: ft.getAttribute('data-text') || '',
      initialStyle: Number(ft.getAttribute('data-style')) || null,
    });
    if (!result) { editor.focus(); return; }
    const replacement = renderFancyText(result.text, result.styleId);
    if (!replacement) return;
    ft.replaceWith(replacement);
    replacement.classList.add('selected');
    scheduleSave(entry);
    updateStatus(entry);
  });

  editor.addEventListener('keydown', (e) => {
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    const sel = editor.querySelector('svg.fancytext.selected');
    if (!sel) return;
    e.preventDefault();
    sel.remove();
    scheduleSave(entry);
    updateStatus(entry);
  });
}

function clearFancyTextSelection(editor) {
  for (const el of editor.querySelectorAll('svg.fancytext.selected')) {
    el.classList.remove('selected');
  }
}

// Insert `node` at the saved Range (or at end of editor if range is null
// or no longer valid). Surrounds the node with zero-width-space sentinels
// so the caret can land on either side — contenteditable otherwise
// refuses to place the caret adjacent to an inline SVG block.
function insertNodeAtRange(editor, node, range) {
  const useRange = range && editor.contains(range.startContainer) ? range : null;
  const sel = window.getSelection();
  if (useRange) {
    sel.removeAllRanges();
    sel.addRange(useRange);
  } else {
    const fallback = document.createRange();
    fallback.selectNodeContents(editor);
    fallback.collapse(false);
    sel.removeAllRanges();
    sel.addRange(fallback);
  }
  const before = document.createTextNode('​');
  const after  = document.createTextNode('​');
  const frag = document.createDocumentFragment();
  frag.appendChild(before);
  frag.appendChild(node);
  frag.appendChild(after);
  const r = sel.getRangeAt(0);
  r.deleteContents();
  r.insertNode(frag);
  // Place caret after the trailing sentinel.
  const place = document.createRange();
  place.setStartAfter(after);
  place.collapse(true);
  sel.removeAllRanges();
  sel.addRange(place);
}

function refreshActiveState(entry) {
  const tb = entry.toolbar;
  if (!tb) return;
  for (const btn of tb.querySelectorAll('.write-btn[data-cmd]')) {
    const cmd = btn.dataset.cmd;
    try { btn.dataset.active = String(!!document.queryCommandState(cmd)); }
    catch { /* unsupported command — leave alone */ }
  }
}

function applyWritability(entry) {
  if (!entry.editor) return;
  const writable = isWritablePath(entry.path);
  entry.writable = writable;
  entry.editor.setAttribute('contenteditable', writable ? 'true' : 'false');
  if (entry.banner) entry.banner.hidden = writable;
  if (entry.toolbar) {
    for (const el of entry.toolbar.querySelectorAll('button, select, input')) {
      el.disabled = !writable;
    }
  }
}

function updateTitle(entry) {
  if (!entry.win) return;
  const newLabel = pathLabel(entry.path).toUpperCase();
  entry.win.setAttribute('label', newLabel);
  const titleEl = entry.win.querySelector('.cb-title');
  if (titleEl?.firstChild) titleEl.firstChild.nodeValue = newLabel;
}

async function loadInto(entry) {
  let body = '';
  try {
    const rec = await readById(entry.id);
    body = rec?.body || '';
  } catch { body = ''; }
  if (entry.editor) setEditorContent(entry.editor, body);
}

// Replace the editor's contents with sanitized DOM built from `html`.
// We never assign `innerHTML` directly — DOMParser builds the fragment
// off-document, we strip dangerous nodes/attributes, then move the
// vetted children into the editor with appendChild. Docs round-trip
// through the VFS and could arrive from a peer, so this guards against
// `<script>`, inline event handlers, and `javascript:` URLs.
function setEditorContent(editor, html) {
  while (editor.firstChild) editor.removeChild(editor.firstChild);
  if (!html) return;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const node of doc.querySelectorAll('script, iframe, object, embed, link, meta, style')) {
    node.remove();
  }
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) { el.removeAttribute(attr.name); continue; }
      if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  for (const node of [...doc.body.childNodes]) editor.appendChild(node);
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (!entry.editor || !entry.id) return;
  if (entry.writable === false) return;
  // editor.innerHTML reads, not assigns — safe.
  writeById(entry.id, { type: 'doc', creator: 'write', body: entry.editor.innerHTML })
    .catch((err) => console.error('[write] save failed:', err));
}

function scheduleSave(entry) {
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function updateStatus(entry) {
  if (!entry.status) return;
  const wordsEl = entry.status.querySelector('.write-words');
  const pathEl  = entry.status.querySelector('.write-path');
  if (wordsEl) wordsEl.textContent = countWords(entry.editor) + ' words';
  if (pathEl)  pathEl.textContent  = entry.path || '';
}

function countWords(editor) {
  if (!editor) return 0;
  const text = (editor.innerText || '').trim();
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

function pathLabel(path) {
  if (!path) return 'Write';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Write';
}

// Walk from /Home down to the parent of `path`, mkdir-ing each segment.
// mkdir is idempotent in userFS so existing folders are no-ops.
async function ensureParentFolders(path) {
  const parts = path.split('/').slice(1, -1);  // drop leading '' and the file name
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    if (cur === '/Home') continue;  // always present
    try { await vfsMkdir(cur); } catch (err) {
      // mkdir on an existing folder throws on some backends — ignore.
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
    }
  }
}

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of writeWindows.values()) {
    if (entry.win === win) { flushSave(entry); return; }
  }
});

window.addEventListener('pagehide', () => {
  for (const entry of writeWindows.values()) flushSave(entry);
});

// File-opener entry point. Called by file-opener.js when a `doc` type
// (or a file with creator='write') is double-clicked.
export function openFile(entry) {
  if (entry?.path) show(entry.path);
}
