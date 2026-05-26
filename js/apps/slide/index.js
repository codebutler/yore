// Slide — HyperCard-style stack editor. One window per VFS inode, JSON
// body, debounced save. Uses the Document Window opt-in (`document:` on
// mountWindow) — same chrome/draft/dirty/rename as Doc/Sheet/Text.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountWindow, getAllInstanceWindows } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { markDocumentEdited } from '../../document-window.js';
import { createHistory, historyKeydown } from '../../undo-history.js';
import { parseStack, serializeStack, addCardAfter, deleteCard, duplicateCard } from './model.js';

const SAVE_DEBOUNCE_MS = 400;

// Undo equality: the serialized stack carries `current` (which card is
// shown), but plain navigation isn't an undoable edit. Normalize it out
// so commit() only records steps when actual content changed.
function stripSlideNav(json) {
  return json.replace(/"current":\s*\d+/, '"current":0');
}

function pathLabel(path) {
  if (!path) return 'Slide';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Slide';
}

function liveSlides() { return getAllInstanceWindows('slide'); }
function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

async function ensureParentFolders(path) {
  const parts = path.split('/').slice(1, -1);
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    if (cur === '/Home') continue;
    try { await vfsMkdir(cur); }
    catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
    }
  }
}

export function create() {
  const slideDocumentCfg = {
    type: 'slide',
    appLabel: 'Slide',
    fileIcon: 'px-card',
    folderIcon: 'px-card',
    draftBody: () => ({
      type: 'slide',
      creator: 'slide',
      body: serializeStack({
        version: 1, width: 640, height: 400, current: 0,
        cards: [{ id: 'card-' + Math.random().toString(36).slice(2,10), paint: '', objects: [] }],
      }),
    }),
    open: (p) => show(p),
  };

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveSlides()) flushSave(win._instance);
  };

  function isVisible() {
    return liveSlides().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute('app') !== 'slide') return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    });
    window.addEventListener('pagehide', onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import('../../document-window.js');
      if (liveSlides().length === 0) {
        const opened = await restoreDrafts(slideDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(slideDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) return;
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, slideDocumentCfg.draftBody());
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: 'slide',
      instanceKey: id,
      title: 'slide:' + id,
      label: pathLabel(entryStat.path),
      document: slideDocumentCfg,
      minimized: true,
      width: 720,
      height: 540,
      body: () => loadTemplate('js/apps/slide/template.html', 'tpl-slide'),
      setup: (mountedWin) => {
        const entry = { win: mountedWin, id, path: entryStat.path, stack: null, saveTimer: null, editLayer: 'card' };
        mountedWin._instance = entry;
        entry.ready = wireSlideWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    return win;
  }

  function hide() {
    for (const win of liveSlides()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try { beforeCloseUnsub?.(); } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener('pagehide', onPageHide);
  }

  async function wireSlideWindow(entry) {
    const rec = await readById(entry.id);
    entry.stack = parseStack(rec?.body || '');

    const cardEl = entry.win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    const { bgForCard } = await import('./model.js');
    const card0 = entry.stack.cards[entry.stack.current];
    renderCard(cardEl, card0, bgForCard(entry.stack, card0), {
      mode: 'author', width: entry.stack.width, height: entry.stack.height,
    });

    updateStatusLabel(entry.win);
    wireStatusbar(entry.win);

    // Undo history over the serialized stack. Every content mutation
    // (toolbar, object author, paint tool) funnels through scheduleSave →
    // commit(); navigation between cards is ignored via stripSlideNav.
    // restore() replays through gotoCard so the card re-renders.
    entry.history = createHistory({
      snapshot: () => serializeStack(entry.stack),
      restore: (json) => { entry.stack = parseStack(json); gotoCard(entry.win, entry.stack.current); },
      equals: (a, b) => stripSlideNav(a) === stripSlideNav(b),
      max: 100,
    });
    entry.win._history = entry.history;
    entry.history.sync();
    entry.win.addEventListener('keydown', (e) => {
      if (e.target.closest('[contenteditable="true"]')) return; // inline text edit owns its keys
      historyKeydown(entry.history, e);
    });

    entry.unfollow = followById(entry.id, /** @type {any} */ ({
      onPath: (newPath) => {
        entry.path = newPath;
        const label = pathLabel(newPath);
        entry.win.setAttribute('label', label);
        const titleEl = entry.win.querySelector('.cb-title-label');
        if (titleEl?.firstChild) titleEl.firstChild.nodeValue = label;
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    }));

    entry.goto = (i) => gotoCard(entry.win, i);
    entry.updateStatusLabel = () => updateStatusLabel(entry.win);

    entry.win.querySelector('.slide-newcard')?.addEventListener('click', () => {
      addCardAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.win.querySelector('.slide-newbg')?.addEventListener('click', async () => {
      const { addBackgroundAfter } = await import('./model.js');
      addBackgroundAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.win.querySelector('.slide-card-label')?.addEventListener('click', (ev) => {
      openJumpMenu(entry.win, ev);
    });

    entry.win.querySelector('.slide-dupcard')?.addEventListener('click', () => {
      duplicateCard(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.win.querySelector('.slide-deletecard')?.addEventListener('click', async () => {
      if (entry.stack.cards.length <= 1) return;
      const { confirmDialog } = await import('../../dialog.js');
      const ok = await confirmDialog(`Delete card ${entry.stack.current + 1}?`);
      if (!ok) return;
      deleteCard(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    const { attachAuthor } = await import('./author.js');
    entry.author = attachAuthor(entry.win, { scheduleSave: (w) => scheduleSave(w) });

    const { attachPaintTool } = await import('./paint-tool.js');
    entry.paintTool = attachPaintTool(entry.win, { scheduleSave: (w) => scheduleSave(w) });

    entry.win.querySelector('.slide-play')?.addEventListener('click', async () => {
      const { startPlay } = await import('./play.js');
      startPlay(entry.win);
    });

    entry.win.querySelector('.slide-present')?.addEventListener('click', async () => {
      const { startPresentation } = await import('./present.js');
      startPresentation(entry.win);
    });
  }

  function wireStatusbar(win) {
    win.querySelector('.slide-prev')?.addEventListener('click', () => {
      const { stack } = win._instance;
      if (stack.current > 0) gotoCard(win, stack.current - 1);
    });
    win.querySelector('.slide-next')?.addEventListener('click', () => {
      const { stack } = win._instance;
      if (stack.current < stack.cards.length - 1) gotoCard(win, stack.current + 1);
    });
  }

  async function gotoCard(win, index) {
    const { stack } = win._instance;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    const cardEl = win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    const { bgForCard } = await import('./model.js');
    const card = stack.cards[stack.current];
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: 'author', width: stack.width, height: stack.height,
    });
    win._instance.author?.onCardChange?.();
    updateStatusLabel(win);
    scheduleSave(win);
  }

  function updateStatusLabel(win) {
    const { stack, editLayer } = win._instance;
    const label = win.querySelector('.slide-card-label');
    if (label) label.textContent = `Card ${stack.current + 1} of ${stack.cards.length}`;
    const chip = win.querySelector('.slide-layer-chip');
    if (chip) {
      chip.textContent = editLayer === 'bg' ? 'Background' : '';
    }
  }

  function scheduleSave(win) {
    const entry = win._instance;
    if (!entry) return;
    if (!isWritablePath(entry.path)) return;
    markDocumentEdited(entry.win);
    entry.history?.commit();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (!isWritablePath(entry.path)) return;
    writeById(entry.id, { type: 'slide', creator: 'slide', body: serializeStack(entry.stack) })
      .catch(e => console.error('[slide] save failed:', e));
  }

  async function openJumpMenu(win, ev) {
    // Capture the anchor before any await — event.currentTarget is
    // nulled out as soon as the synchronous dispatch returns.
    const anchor = /** @type {HTMLElement} */ (ev.currentTarget);
    const r = anchor.getBoundingClientRect();
    const { openMenu } = await import('../../menu.js');
    const { assignBg, TRANSITIONS } = await import('./model.js');
    const { stack } = win._instance;
    const items = stack.cards.map((c, i) => {
      const firstText = c.objects.find(o => o.kind === 'text' && o.content);
      const hint = firstText ? ` — ${truncate(firstText.content, 30)}` : '';
      return {
        label: `Card ${i + 1}${hint}`,
        indicator: 'radio',
        current: i === stack.current,
        action: () => gotoCard(win, i),
      };
    });

    // Reassign the current card to a different background. Only offered
    // when the stack has more than one background to choose between.
    if (stack.backgrounds.length > 1) {
      const curCard = stack.cards[stack.current];
      const bgItems = stack.backgrounds.map((bg, i) => {
        const count = stack.cards.filter(c => c.bgId === bg.id).length;
        return {
          label: `Background ${i + 1} (${count} card${count === 1 ? '' : 's'})`,
          indicator: 'radio',
          current: bg.id === curCard.bgId,
          action: () => { assignBg(stack, stack.current, bg.id); gotoCard(win, stack.current); },
        };
      });
      items.push({ separator: true });
      items.push({ label: `Background of Card ${stack.current + 1}`, items: bgItems });
    }

    // Entry transition for the current card (plays in Play / Present).
    const curCard = stack.cards[stack.current];
    const transItems = TRANSITIONS.map(t => ({
      label: t.label,
      indicator: 'radio',
      current: (curCard.transition || 'none') === t.id,
      action: () => { curCard.transition = t.id; scheduleSave(win); },
    }));
    items.push({ separator: true });
    items.push({ label: `Transition entering Card ${stack.current + 1}`, items: transItems });

    openMenu({ x: r.left, y: r.bottom, items });
  }

  function truncate(s, n) {
    s = String(s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // Re-exposed for later modules.
  return { show, hide, isVisible, openFile, onQuit, _internal: { gotoCard, scheduleSave, updateStatusLabel } };
}
