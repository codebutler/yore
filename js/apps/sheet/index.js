// Sheet — spreadsheet for the Work category. One window per VFS inode,
// JSON body, debounced save. Mirrors the Write app's lifecycle but the
// content surface is a <table> grid + an absolutely-positioned overlay
// for clipart/FancyText shapes that float on top of cells.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { stat as vfsStat, readById, writeById, write as vfsWrite, mkdir as vfsMkdir, isWritablePath } from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';
import { recalc } from './formula.js';

const DEFAULT_PATH = '/Home/Documents/Sheet/Untitled.xls';
const SAVE_DEBOUNCE_MS = 400;

const DEFAULT_COLS = 26;
const DEFAULT_ROWS = 100;
const DEFAULT_COL_WIDTH  = 80;
const DEFAULT_ROW_HEIGHT = 22;
const HEADER_COL_WIDTH   = 36;

const sheetWindows = new Map();

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  for (const entry of sheetWindows.values()) {
    if (entry.win && isWinVisible(entry.win)) return true;
  }
  return false;
}

export async function show(path) {
  const target = path || DEFAULT_PATH;
  let entryStat = await vfsStat(target).catch(() => null);
  if (!entryStat) {
    if (!isWritablePath(target)) {
      console.warn('[sheet] cannot open missing read-only file:', target);
      return;
    }
    await ensureParentFolders(target).catch(() => null);
    const created = await vfsWrite(target, {
      type: 'xls',
      creator: 'sheet',
      body: emptyBodyJson(),
    });
    entryStat = created;
  }
  const id = entryStat.id;
  const doc = await ensureSheetWindow(id, entryStat.path);
  showWindowGroup(doc.win);
}

export function hide() {
  for (const entry of sheetWindows.values()) {
    if (entry.win && isWinVisible(entry.win)) {
      flushSave(entry);
      hideWindowGroup(entry.win);
    }
  }
}

export function openFile(entry) {
  if (entry?.path) show(entry.path);
}

async function ensureSheetWindow(id, path) {
  const existing = sheetWindows.get(id);
  if (existing) return existing.mountPromise;
  const entry = {
    id, path,
    win: null, banner: null, toolbar: null, formulaInput: null, cellRefEl: null,
    grid: null, scroller: null, overlay: null,
    status: null, statusPath: null, statusSummary: null,
    saveTimer: null, dirty: false, writable: true,
    state: emptyBody(),
    active: { col: 1, row: 1 },
  };
  entry.mountPromise = buildSheetWindow(entry).then(() => entry);
  sheetWindows.set(id, entry);
  return entry.mountPromise;
}

async function buildSheetWindow(entry) {
  entry.win = await mountApp({
    app: 'sheet',
    title: 'sheet:' + entry.id,
    label: pathLabel(entry.path).toUpperCase(),
    minimized: true,
    body: () => loadTemplate('js/apps/sheet/template.html', 'tpl-sheet'),
  });
  entry.banner         = entry.win.querySelector('.sheet-banner');
  entry.toolbar        = entry.win.querySelector('.sheet-toolbar');
  entry.formulaInput   = entry.win.querySelector('.sheet-formula-input');
  entry.cellRefEl      = entry.win.querySelector('.sheet-cellref');
  entry.grid           = entry.win.querySelector('.sheet-grid');
  entry.scroller       = entry.win.querySelector('.sheet-grid-scroller');
  entry.overlay        = entry.win.querySelector('.sheet-overlay');
  entry.status         = entry.win.querySelector('.sheet-status');
  entry.statusPath     = entry.win.querySelector('.sheet-stat-path');
  entry.statusSummary  = entry.win.querySelector('.sheet-stat-summary');

  await loadInto(entry);
  applyWritability(entry);
  renderGrid(entry);
  setActive(entry, entry.active.col, entry.active.row);
  updateStatus(entry);
  wireGrid(entry);
  wireFormulaBar(entry);
  wireOverlay(entry);
  wireToolbarShapes(entry);
  wireToolbarFormat(entry);
  wireExport(entry);
  refreshToolbarActiveState(entry);

  entry.unfollow = followById(entry.id, {
    onPath: (newPath) => {
      entry.path = newPath;
      updateTitle(entry);
      applyWritability(entry);
      updateStatus(entry);
    },
    onGone: () => {
      hideWindowGroup(entry.win);
      sheetWindows.delete(entry.id);
      entry.unfollow?.();
    },
  });
}

function emptyBody() {
  return { version: 1, cells: {}, cols: {}, rows: {}, images: [] };
}

function emptyBodyJson() {
  return JSON.stringify(emptyBody());
}

async function loadInto(entry) {
  try {
    const rec = await readById(entry.id);
    const raw = rec?.body || emptyBodyJson();
    const parsed = JSON.parse(raw);
    entry.state = normalizeState(parsed);
  } catch (err) {
    console.error('[sheet] body parse failed:', err);
    entry.state = emptyBody();
  }
  // Refresh computed values from formula sources. Stored `v` survives
  // for peers that can't recalc, but local opens always recompute.
  try { recalc(entry.state); }
  catch (err) { console.error('[sheet] recalc on load failed:', err); }
}

function normalizeState(s) {
  return {
    version: 1,
    cells:  isObject(s?.cells)  ? s.cells  : {},
    cols:   isObject(s?.cols)   ? s.cols   : {},
    rows:   isObject(s?.rows)   ? s.rows   : {},
    images: Array.isArray(s?.images) ? s.images : [],
  };
}

function isObject(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }

export function colLetter(idx) {
  let s = '';
  let n = idx;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function letterCol(letters) {
  let n = 0;
  for (const c of letters.toUpperCase()) {
    if (c < 'A' || c > 'Z') return 0;
    n = n * 26 + (c.charCodeAt(0) - 64);
  }
  return n;
}

export function cellRef(col, row) {
  return colLetter(col) + row;
}

export function parseRef(ref) {
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(String(ref || '').toUpperCase());
  if (!m) return null;
  const col = letterCol(m[1]);
  const row = Number(m[2]);
  if (!col || !row) return null;
  return { col, row };
}

function colWidth(entry, col) {
  const letter = colLetter(col);
  return entry.state.cols[letter] || DEFAULT_COL_WIDTH;
}

function rowHeight(entry, row) {
  return entry.state.rows[String(row)] || DEFAULT_ROW_HEIGHT;
}

function renderGrid(entry) {
  const thead = entry.grid.querySelector('thead');
  const tbody = entry.grid.querySelector('tbody');
  while (thead.firstChild) thead.removeChild(thead.firstChild);
  while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

  const cols = DEFAULT_COLS;
  const rows = DEFAULT_ROWS;

  let colgroup = entry.grid.querySelector('colgroup');
  if (!colgroup) {
    colgroup = document.createElement('colgroup');
    entry.grid.insertBefore(colgroup, thead);
  }
  while (colgroup.firstChild) colgroup.removeChild(colgroup.firstChild);
  const corner = document.createElement('col');
  corner.style.width = HEADER_COL_WIDTH + 'px';
  colgroup.appendChild(corner);
  for (let c = 1; c <= cols; c++) {
    const colEl = document.createElement('col');
    colEl.style.width = colWidth(entry, c) + 'px';
    colEl.dataset.col = String(c);
    colgroup.appendChild(colEl);
  }

  const headRow = document.createElement('tr');
  const cornerTh = document.createElement('th');
  cornerTh.className = 'sheet-corner';
  headRow.appendChild(cornerTh);
  for (let c = 1; c <= cols; c++) {
    const th = document.createElement('th');
    th.textContent = colLetter(c);
    th.dataset.col = String(c);
    const grip = document.createElement('span');
    grip.className = 'sheet-resize-col';
    grip.dataset.col = String(c);
    th.appendChild(grip);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);

  for (let r = 1; r <= rows; r++) {
    const tr = document.createElement('tr');
    tr.dataset.row = String(r);
    tr.style.height = rowHeight(entry, r) + 'px';
    const rowTh = document.createElement('th');
    rowTh.textContent = String(r);
    rowTh.dataset.row = String(r);
    const grip = document.createElement('span');
    grip.className = 'sheet-resize-row';
    grip.dataset.row = String(r);
    rowTh.appendChild(grip);
    tr.appendChild(rowTh);
    for (let c = 1; c <= cols; c++) {
      const td = document.createElement('td');
      td.className = 'sheet-cell';
      td.dataset.col = String(c);
      td.dataset.row = String(r);
      const span = document.createElement('span');
      span.className = 'sheet-cell-text';
      td.appendChild(span);
      paintCell(entry, td, c, r);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function paintCell(entry, td, col, row) {
  const ref = cellRef(col, row);
  const cell = entry.state.cells[ref];
  const span = td.querySelector('.sheet-cell-text');
  if (!cell) {
    span.textContent = '';
    delete td.dataset.bold;
    delete td.dataset.italic;
    delete td.dataset.align;
    td.classList.remove('error');
    return;
  }
  span.textContent = formatValue(cell);
  td.dataset.bold   = cell.bold   ? '1' : '';
  td.dataset.italic = cell.italic ? '1' : '';
  if (cell.align) td.dataset.align = cell.align;
  else delete td.dataset.align;
  td.classList.toggle('error', typeof cell.v === 'string' && cell.v.startsWith('#'));
}

// Render `cell.v` for display. Errors and explicit strings pass
// through unchanged; numeric values respect cell.fmt.
function formatValue(cell) {
  if (cell.v == null) return '';
  if (typeof cell.v === 'string') return cell.v;     // including '#...' errors
  if (typeof cell.v === 'boolean') return cell.v ? 'TRUE' : 'FALSE';
  if (typeof cell.v !== 'number' || !Number.isFinite(cell.v)) return String(cell.v);
  switch (cell.fmt) {
    case 'currency':
      return '$' + cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case 'percent':
      return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + '%';
    case 'number':
      return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
  }
  return String(cell.v);
}

function cellTd(entry, col, row) {
  return entry.grid.querySelector(
    'td.sheet-cell[data-col="' + col + '"][data-row="' + row + '"]'
  );
}

function setActive(entry, col, row) {
  col = Math.max(1, Math.min(DEFAULT_COLS, col));
  row = Math.max(1, Math.min(DEFAULT_ROWS, row));
  const prev = entry.active;
  if (prev) {
    const prevTd = cellTd(entry, prev.col, prev.row);
    prevTd?.classList.remove('active');
  }
  entry.active = { col, row };
  const td = cellTd(entry, col, row);
  td?.classList.add('active');
  if (entry.cellRefEl) entry.cellRefEl.textContent = cellRef(col, row);
  if (entry.formulaInput) {
    const cell = entry.state.cells[cellRef(col, row)];
    entry.formulaInput.value = cell?.f != null ? cell.f : (cell?.v == null ? '' : String(cell.v));
  }
  td?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (entry.toolbar) refreshToolbarActiveState(entry);
}

// ── Cell editing + keyboard nav ───────────────────────────────────────

function wireGrid(entry) {
  // Grid must be focusable to receive keydown when no cell is being
  // edited. Editing puts focus on the contenteditable span instead.
  entry.grid.setAttribute('tabindex', '0');
  wireResize(entry);

  entry.grid.addEventListener('click', (e) => {
    // Resize handles consume their own clicks; ignore them here.
    if (e.target.classList.contains('sheet-resize-col') ||
        e.target.classList.contains('sheet-resize-row')) return;
    const td = e.target.closest('td.sheet-cell');
    if (!td) return;
    const col = +td.dataset.col;
    const row = +td.dataset.row;
    if (entry.editingTd && entry.editingTd !== td) commitEdit(entry, 0, 0);
    setActive(entry, col, row);
    entry.grid.focus();
  });

  entry.grid.addEventListener('dblclick', (e) => {
    const td = e.target.closest('td.sheet-cell');
    if (!td || entry.writable === false) return;
    enterEdit(entry, +td.dataset.col, +td.dataset.row);
  });

  entry.grid.addEventListener('keydown', (e) => handleGridKey(entry, e));
}

function handleGridKey(entry, e) {
  if (entry.editingTd) {
    if (e.key === 'Escape') { e.preventDefault(); cancelEdit(entry); return; }
    if (e.key === 'Enter')  { e.preventDefault(); commitEdit(entry, 0, e.shiftKey ? -1 : 1); return; }
    if (e.key === 'Tab')    { e.preventDefault(); commitEdit(entry, e.shiftKey ? -1 : 1, 0); return; }
    return;  // arrows + typing belong to the contenteditable span
  }
  const { col, row } = entry.active;
  switch (e.key) {
    case 'ArrowLeft':  e.preventDefault(); setActive(entry, col - 1, row); return;
    case 'ArrowRight': e.preventDefault(); setActive(entry, col + 1, row); return;
    case 'ArrowUp':    e.preventDefault(); setActive(entry, col, row - 1); return;
    case 'ArrowDown':  e.preventDefault(); setActive(entry, col, row + 1); return;
    case 'Tab':        e.preventDefault(); setActive(entry, col + (e.shiftKey ? -1 : 1), row); return;
    case 'Home':       e.preventDefault(); setActive(entry, 1, row);              return;
    case 'End':        e.preventDefault(); setActive(entry, DEFAULT_COLS, row);   return;
    case 'Enter':      e.preventDefault(); enterEdit(entry, col, row);            return;
    case 'F2':         e.preventDefault(); enterEdit(entry, col, row);            return;
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      if (entry.writable === false) return;
      // If an overlay image is selected, delete it; otherwise blank the
      // active cell.
      import('./overlay.js').then((overlay) => {
        if (overlay.hasSelectedImage(entry)) overlay.deleteSelectedImage(entry);
        else setCellValue(entry, col, row, '');
      });
      return;
  }
  // Printable single character — start editing with that character.
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (entry.writable === false) return;
    e.preventDefault();
    enterEdit(entry, col, row, e.key);
  }
}

function enterEdit(entry, col, row, initialText) {
  if (entry.writable === false) return;
  if (entry.editingTd) commitEdit(entry, 0, 0);
  setActive(entry, col, row);
  const td = cellTd(entry, col, row);
  if (!td) return;
  const span = td.querySelector('.sheet-cell-text');
  const ref = cellRef(col, row);
  const cur = entry.state.cells[ref];
  const text = initialText != null
    ? initialText
    : (cur?.f != null ? cur.f : (cur?.v == null ? '' : String(cur.v)));
  span.textContent = text;
  span.contentEditable = 'true';
  td.classList.add('editing');
  span.focus();
  const range = document.createRange();
  range.selectNodeContents(span);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  entry.editingTd = td;
  entry.editingPrev = cur ? { ...cur } : null;
  const onBlur = () => {
    span.removeEventListener('blur', onBlur);
    if (entry.editingTd === td) commitEdit(entry, 0, 0);
  };
  span.addEventListener('blur', onBlur);
}

function commitEdit(entry, dCol, dRow) {
  const td = entry.editingTd;
  if (!td) return;
  const span = td.querySelector('.sheet-cell-text');
  const text = span.textContent;
  const col = +td.dataset.col;
  const row = +td.dataset.row;
  span.contentEditable = 'false';
  td.classList.remove('editing');
  entry.editingTd = null;
  entry.editingPrev = null;
  setCellValue(entry, col, row, text);
  if (dCol !== 0 || dRow !== 0) {
    setActive(entry, col + dCol, row + dRow);
  }
  entry.grid.focus();
}

function cancelEdit(entry) {
  const td = entry.editingTd;
  if (!td) return;
  const col = +td.dataset.col;
  const row = +td.dataset.row;
  if (entry.editingPrev) entry.state.cells[cellRef(col, row)] = entry.editingPrev;
  else delete entry.state.cells[cellRef(col, row)];
  const span = td.querySelector('.sheet-cell-text');
  span.contentEditable = 'false';
  td.classList.remove('editing');
  paintCell(entry, td, col, row);
  entry.editingTd = null;
  entry.editingPrev = null;
  // Re-sync the formula bar with the restored value.
  if (entry.formulaInput && entry.active.col === col && entry.active.row === row) {
    const cur = entry.state.cells[cellRef(col, row)];
    entry.formulaInput.value = cur?.f != null ? cur.f : (cur?.v == null ? '' : String(cur.v));
  }
  entry.grid.focus();
}

// Persist a value into a cell. Three cases:
//   1. Empty → delete the entry.
//   2. Source starts with '='  → store as formula (`f`), then recalc
//      the whole sheet (cheap for our grid size, simpler than tracking
//      reverse dependencies).
//   3. Otherwise → numeric strings become numbers, rest stay strings.
function setCellValue(entry, col, row, rawText) {
  const ref = cellRef(col, row);
  const text = rawText == null ? '' : String(rawText);
  const trimmed = text.trim();
  const existing = entry.state.cells[ref];
  if (trimmed === '') {
    if (existing) delete entry.state.cells[ref];
  } else if (trimmed.startsWith('=')) {
    entry.state.cells[ref] = { ...(existing || {}), f: trimmed, v: 0 };
  } else {
    const numeric = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(trimmed);
    const v = numeric ? Number(trimmed) : trimmed;
    const next = { ...(existing || {}), v };
    delete next.f;
    entry.state.cells[ref] = next;
  }
  try { recalc(entry.state); }
  catch (err) { console.error('[sheet] recalc failed:', err); }
  repaintAllCells(entry);
  if (entry.formulaInput && entry.active.col === col && entry.active.row === row) {
    const cur = entry.state.cells[ref];
    entry.formulaInput.value = cur?.f != null ? cur.f : (cur?.v == null ? '' : String(cur.v));
  }
  scheduleSave(entry);
  updateStatus(entry);
}

// After a recalc, every formula cell may have changed — repaint the
// whole grid. Cheap at the current grid size (~2.6k cells).
function repaintAllCells(entry) {
  const tbody = entry.grid.querySelector('tbody');
  if (!tbody) return;
  for (const td of tbody.querySelectorAll('td.sheet-cell')) {
    paintCell(entry, td, +td.dataset.col, +td.dataset.row);
  }
}

// ── Column/row resize ─────────────────────────────────────────────────
//
// Drag the small grip on a header's right (or bottom) edge to change
// the column's width (or row's height). Persists into state.cols /
// state.rows; defaults stay implicit. Min sizes prevent the column
// from collapsing past the grip itself.

const MIN_COL_WIDTH = 28;
const MIN_ROW_HEIGHT = 16;

function wireResize(entry) {
  entry.grid.addEventListener('pointerdown', (e) => {
    if (entry.writable === false) return;
    if (e.target.classList.contains('sheet-resize-col')) {
      e.preventDefault();
      startColResize(entry, +e.target.dataset.col, e);
    } else if (e.target.classList.contains('sheet-resize-row')) {
      e.preventDefault();
      startRowResize(entry, +e.target.dataset.row, e);
    }
  });
}

function startColResize(entry, col, downEvent) {
  const letter = colLetter(col);
  const startX = downEvent.clientX;
  const startW = colWidth(entry, col);
  const colEl = entry.grid.querySelector(`colgroup col[data-col="${col}"]`);
  if (!colEl) return;
  document.body.style.cursor = 'col-resize';
  const move = (e) => {
    const w = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
    colEl.style.width = w + 'px';
  };
  const up = (e) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.body.style.cursor = '';
    const finalW = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
    if (finalW === DEFAULT_COL_WIDTH) delete entry.state.cols[letter];
    else entry.state.cols[letter] = finalW;
    scheduleSave(entry);
    entry.onColResize?.(col);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
}

function startRowResize(entry, row, downEvent) {
  const key = String(row);
  const startY = downEvent.clientY;
  const startH = rowHeight(entry, row);
  const tr = entry.grid.querySelector(`tbody tr[data-row="${row}"]`);
  if (!tr) return;
  document.body.style.cursor = 'row-resize';
  const move = (e) => {
    const h = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
    tr.style.height = h + 'px';
  };
  const up = (e) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.body.style.cursor = '';
    const finalH = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
    if (finalH === DEFAULT_ROW_HEIGHT) delete entry.state.rows[key];
    else entry.state.rows[key] = finalH;
    scheduleSave(entry);
    entry.onRowResize?.(row);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
}

async function wireOverlay(entry) {
  const overlay = await import('./overlay.js');
  overlay.mountOverlay(entry);
  // Clicks inside the overlay are handled by overlay.js (per-image
  // pointerdown). Clicks elsewhere in the grid drop the selection.
  entry.grid.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.sheet-image')) return;
    overlay.clearOverlaySelection(entry);
  });
}

function wireToolbarShapes(entry) {
  const clipart = entry.toolbar.querySelector('.sheet-clipart-btn');
  clipart?.addEventListener('click', async () => {
    const { insertClipart } = await import('./overlay.js');
    insertClipart(entry);
  });
  const fancy = entry.toolbar.querySelector('.sheet-fancytext-btn');
  fancy?.addEventListener('click', async () => {
    const { insertFancyText } = await import('./overlay.js');
    insertFancyText(entry);
  });
}

// Number format + style toolbar buttons. Each acts on the active cell.
// Re-clicking the active format/style toggles it off.
function wireToolbarFormat(entry) {
  for (const btn of entry.toolbar.querySelectorAll('.sheet-btn[data-fmt]')) {
    btn.addEventListener('click', () => {
      const fmt = btn.dataset.fmt;
      applyCellMutation(entry, (cell) => {
        cell.fmt = cell.fmt === fmt ? undefined : fmt;
      });
    });
  }
  const styleMap = {
    bold:        (c) => { c.bold   = !c.bold;   },
    italic:      (c) => { c.italic = !c.italic; },
    alignLeft:   (c) => { c.align  = c.align === 'left'   ? undefined : 'left';   },
    alignCenter: (c) => { c.align  = c.align === 'center' ? undefined : 'center'; },
    alignRight:  (c) => { c.align  = c.align === 'right'  ? undefined : 'right';  },
  };
  for (const btn of entry.toolbar.querySelectorAll('.sheet-btn[data-cmd]')) {
    const cmd = btn.dataset.cmd;
    const fn = styleMap[cmd];
    if (!fn) continue;
    btn.addEventListener('click', () => applyCellMutation(entry, fn));
  }
}

// Apply a mutation to the active cell (creating it if missing), then
// repaint + refresh + save. Drops the cell record entirely if every
// meaningful field is empty so we don't accumulate { } husks.
function applyCellMutation(entry, fn) {
  if (entry.writable === false) return;
  const { col, row } = entry.active;
  const ref = cellRef(col, row);
  const cell = entry.state.cells[ref] || {};
  fn(cell);
  // Normalize: strip undefined keys.
  for (const k of Object.keys(cell)) if (cell[k] === undefined) delete cell[k];
  if (Object.keys(cell).length === 0) delete entry.state.cells[ref];
  else entry.state.cells[ref] = cell;
  paintCell(entry, cellTd(entry, col, row), col, row);
  refreshToolbarActiveState(entry);
  scheduleSave(entry);
}

function refreshToolbarActiveState(entry) {
  const { col, row } = entry.active;
  const cell = entry.state.cells[cellRef(col, row)] || {};
  for (const btn of entry.toolbar.querySelectorAll('.sheet-btn[data-fmt]')) {
    btn.dataset.active = String(btn.dataset.fmt === cell.fmt);
  }
  for (const btn of entry.toolbar.querySelectorAll('.sheet-btn[data-cmd]')) {
    const cmd = btn.dataset.cmd;
    const active =
      (cmd === 'bold'        && !!cell.bold)   ||
      (cmd === 'italic'      && !!cell.italic) ||
      (cmd === 'alignLeft'   && cell.align === 'left')   ||
      (cmd === 'alignCenter' && cell.align === 'center') ||
      (cmd === 'alignRight'  && cell.align === 'right');
    btn.dataset.active = String(active);
  }
}

function wireExport(entry) {
  const btn = entry.toolbar.querySelector('.sheet-export-btn');
  btn?.addEventListener('click', () => exportCsv(entry));
}

// CSV export — raw values only, no formulas, no formats, no images.
// Walks the live cells map to find the used bounding box, then emits
// rows × cols with RFC 4180 quoting.
function exportCsv(entry) {
  let maxCol = 0, maxRow = 0;
  for (const ref of Object.keys(entry.state.cells)) {
    const p = parseRef(ref);
    if (!p) continue;
    if (p.col > maxCol) maxCol = p.col;
    if (p.row > maxRow) maxRow = p.row;
  }
  if (maxCol === 0 || maxRow === 0) {
    // Empty sheet — write a single blank line so the download isn't
    // an awkward zero-byte file.
    triggerDownload(entry, '\n');
    return;
  }
  const rows = [];
  for (let r = 1; r <= maxRow; r++) {
    const row = [];
    for (let c = 1; c <= maxCol; c++) {
      const cell = entry.state.cells[cellRef(c, r)];
      row.push(cell == null ? '' : csvField(cell.v));
    }
    rows.push(row.join(','));
  }
  triggerDownload(entry, rows.join('\n') + '\n');
}

function csvField(v) {
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function triggerDownload(entry, body) {
  const name = (pathLabel(entry.path).replace(/\.xls$/i, '') || 'Sheet') + '.csv';
  const blob = new Blob([body], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function wireFormulaBar(entry) {
  const input = entry.formulaInput;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const { col, row } = entry.active;
      setCellValue(entry, col, row, input.value);
      entry.grid.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      const ref = cellRef(entry.active.col, entry.active.row);
      const cell = entry.state.cells[ref];
      input.value = cell?.f != null ? cell.f : (cell?.v == null ? '' : String(cell.v));
      entry.grid.focus();
    }
  });
}

function applyWritability(entry) {
  const writable = isWritablePath(entry.path);
  entry.writable = writable;
  if (entry.banner) entry.banner.hidden = writable;
  if (entry.toolbar) {
    for (const el of entry.toolbar.querySelectorAll('button, select, input')) {
      el.disabled = !writable;
    }
  }
  if (entry.formulaInput) entry.formulaInput.readOnly = !writable;
}

function updateStatus(entry) {
  if (entry.statusPath)    entry.statusPath.textContent    = entry.path || '';
  if (entry.statusSummary) entry.statusSummary.textContent = summarize(entry);
}

function summarize(entry) {
  const n = Object.keys(entry.state.cells).length;
  const imgs = entry.state.images.length;
  const parts = [];
  parts.push(n === 1 ? '1 cell' : n + ' cells');
  if (imgs > 0) parts.push(imgs === 1 ? '1 image' : imgs + ' images');
  return parts.join(' • ');
}

function updateTitle(entry) {
  if (!entry.win) return;
  const base = pathLabel(entry.path).toUpperCase();
  const newLabel = entry.dirty ? '• ' + base : base;
  entry.win.setAttribute('label', newLabel);
  const titleEl = entry.win.querySelector('.cb-title');
  if (titleEl?.firstChild) titleEl.firstChild.nodeValue = newLabel;
}

function serializeBody(entry) {
  return JSON.stringify(entry.state);
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (!entry.id) return;
  if (entry.writable === false) return;
  writeById(entry.id, { type: 'xls', creator: 'sheet', body: serializeBody(entry) })
    .then(() => {
      entry.dirty = false;
      updateTitle(entry);
    })
    .catch((err) => {
      console.error('[sheet] save failed:', err);
      showSaveErrorToast(entry, err);
    });
}

function showSaveErrorToast(entry, err) {
  const toast = document.createElement('div');
  toast.className = 'cb-toast';
  const msg = err && err.code === 'EROFS'
    ? '"' + pathLabel(entry.path) + '" is read-only — changes not saved.'
    : 'Could not save "' + pathLabel(entry.path) + '".';
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

function scheduleSave(entry) {
  if (!entry.dirty) {
    entry.dirty = true;
    updateTitle(entry);
  }
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function pathLabel(path) {
  if (!path) return 'Sheet';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Sheet';
}

async function ensureParentFolders(path) {
  const parts = path.split('/').slice(1, -1);
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    if (cur === '/Home') continue;
    try { await vfsMkdir(cur); } catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
    }
  }
}

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of sheetWindows.values()) {
    if (entry.win === win) { flushSave(entry); return; }
  }
});

window.addEventListener('pagehide', () => {
  for (const entry of sheetWindows.values()) flushSave(entry);
});

export {
  sheetWindows,
  scheduleSave,
  paintCell,
  renderGrid,
  setActive,
  cellTd,
  colWidth,
  rowHeight,
  updateStatus,
  updateTitle,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
};
