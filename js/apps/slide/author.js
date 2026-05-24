// Author-mode controller: tool selection, drag-to-place, select/move/
// resize, double-click-to-edit. Mutates the live stack on win._instance
// and re-renders on every committed change.

import { renderCard } from './render.js';
import { newObject } from './model.js';

export function attachAuthor(win, { scheduleSave }) {
  const cardEl = win.querySelector('.slide-card');
  let tool = 'pointer';
  let selectedId = null;

  function setTool(name) {
    const prev = tool;
    tool = name;
    cardEl.dataset.tool = name;
    win.querySelectorAll('.slide-tool').forEach(b => {
      if (b.dataset.tool === name) b.setAttribute('data-active', '');
      else b.removeAttribute('data-active');
    });
    if (name !== 'pointer') select(null);
    // Paint hook (Task 6) — index.js sets these on win._instance.
    if (name === 'paint') win._instance.paintTool?.activate();
    else if (prev === 'paint') {
      win._instance.paintTool?.deactivate();
      rerender();
    }
  }
  win.querySelectorAll('.slide-tool').forEach(b => {
    b.addEventListener('click', () => setTool(b.dataset.tool));
  });
  setTool('pointer');

  function select(id) {
    selectedId = id;
    cardEl.querySelectorAll('.slide-obj').forEach(el => {
      el.classList.toggle('is-selected', el.dataset.id === id);
    });
  }
  function currentCard() {
    const { stack } = win._instance;
    return stack.cards[stack.current];
  }
  function findObj(id) {
    return currentCard().objects.find(o => o.id === id);
  }
  function rerender() {
    const { stack } = win._instance;
    renderCard(cardEl, currentCard(), { mode: 'author', width: stack.width, height: stack.height });
    if (selectedId) select(selectedId);
  }

  cardEl.addEventListener('pointerdown', (e) => {
    // Paint mode owns its own pointerdown — bail.
    if (tool === 'paint') return;
    const objEl  = e.target.closest('.slide-obj');
    const handle = e.target.closest('.slide-resize');

    if (tool === 'pointer') {
      if (handle && objEl) { beginResize(objEl, e); }
      else if (objEl)      { select(objEl.dataset.id); beginMove(objEl, e); }
      else                   select(null);
      return;
    }

    if (tool === 'image') {
      e.preventDefault();
      (async () => {
        const { pickPath } = await import('../../file-picker.js');
        const path = await pickPath({ mode: 'open', accept: ['image'] });
        if (!path) { setTool('pointer'); return; }
        const { readBlob } = await import('../../vfs/index.js');
        const blob = await readBlob(path);
        const src = await blobToDataURL(blob);
        const dim = await imgDimensions(src);
        const { stack } = win._instance;
        const r2 = cardEl.getBoundingClientRect();
        const x = Math.round(e.clientX - r2.left);
        const y = Math.round(e.clientY - r2.top);
        const w = Math.min(dim.w, stack.width  - x);
        const h = Math.min(dim.h, stack.height - y);
        const obj = newObject('image', { x, y, w, h, src });
        currentCard().objects.push(obj);
        rerender();
        select(obj.id);
        setTool('pointer');
        scheduleSave(win);
      })();
      return;
    }

    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);

    const obj = newObject(tool, { x, y, w: 1, h: 1 });
    currentCard().objects.push(obj);
    rerender();
    select(obj.id);
    const newEl = cardEl.querySelector(`.slide-obj[data-id="${obj.id}"]`);
    beginResize(newEl, e, /*fromZero*/ true);
  });

  function beginMove(objEl, downEv) {
    const obj = findObj(objEl.dataset.id);
    const startX = downEv.clientX, startY = downEv.clientY;
    const ox = obj.x, oy = obj.y;
    const { stack } = win._instance;
    const move = (ev) => {
      obj.x = clamp(ox + ev.clientX - startX, 0, stack.width  - obj.w);
      obj.y = clamp(oy + ev.clientY - startY, 0, stack.height - obj.h);
      objEl.style.left = obj.x + 'px';
      objEl.style.top  = obj.y + 'px';
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      scheduleSave(win);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function beginResize(objEl, downEv, fromZero = false) {
    const obj = findObj(objEl.dataset.id);
    const r = cardEl.getBoundingClientRect();
    const ow = obj.w, oh = obj.h;
    const startX = downEv.clientX, startY = downEv.clientY;
    const move = (ev) => {
      if (fromZero) {
        obj.w = Math.max(10, Math.round(ev.clientX - r.left - obj.x));
        obj.h = Math.max(10, Math.round(ev.clientY - r.top  - obj.y));
      } else {
        obj.w = Math.max(10, ow + ev.clientX - startX);
        obj.h = Math.max(10, oh + ev.clientY - startY);
      }
      objEl.style.width  = obj.w + 'px';
      objEl.style.height = obj.h + 'px';
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (fromZero && tool !== 'pointer') setTool('pointer');
      scheduleSave(win);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // Double-click on a text field → contenteditable inline edit.
  cardEl.addEventListener('dblclick', (e) => {
    const objEl = e.target.closest('.slide-obj-text');
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id);
    if (!obj) return;
    objEl.setAttribute('contenteditable', 'true');
    objEl.focus();
    const endEdit = () => {
      objEl.removeAttribute('contenteditable');
      obj.content = objEl.textContent;
      scheduleSave(win);
      objEl.removeEventListener('blur', endEdit);
    };
    objEl.addEventListener('blur', endEdit);
  });

  // Double-click on a button → open properties dialog.
  cardEl.addEventListener('dblclick', async (e) => {
    const objEl = e.target.closest('.slide-obj-button');
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id);
    if (!obj) return;
    e.stopPropagation();
    await openButtonDialog(obj);
  });

  async function openButtonDialog(obj) {
    const { customDialog } = await import('../../dialog.js');
    const { stack } = win._instance;

    const wrap = document.createElement('div');
    wrap.className = 'slide-button-dialog';

    const labelRow = document.createElement('label');
    labelRow.append('Label');
    labelRow.appendChild(document.createElement('br'));
    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.value = obj.label || '';
    labelInput.style.width = '100%';
    labelRow.appendChild(labelInput);
    wrap.appendChild(labelRow);

    wrap.appendChild(document.createElement('br'));

    const linkRow = document.createElement('label');
    linkRow.append('Link to');
    linkRow.appendChild(document.createElement('br'));
    const linkSel = document.createElement('cb-select');
    linkSel.style.width = '100%';
    const opts = [
      { value: 'rel:next',  label: 'Next card' },
      { value: 'rel:prev',  label: 'Previous card' },
      { value: 'rel:first', label: 'First card' },
      { value: 'rel:last',  label: 'Last card' },
      ...stack.cards.map((_, i) => ({ value: 'card:' + i, label: `Card ${i + 1}` })),
      { value: 'url',  label: 'Open URL…' },
      { value: 'file', label: 'Open file…' },
    ];
    linkSel.options = opts;
    linkSel.value = linkToKey(obj.link);
    linkRow.appendChild(linkSel);
    wrap.appendChild(linkRow);

    // URL row
    const urlRow = document.createElement('div');
    urlRow.hidden = true;
    const urlLab = document.createElement('label');
    urlLab.append('URL');
    urlLab.appendChild(document.createElement('br'));
    const urlInput = document.createElement('input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://…';
    urlInput.style.width = '100%';
    urlInput.value = obj.link?.kind === 'url' ? obj.link.url : '';
    urlLab.appendChild(urlInput);
    urlRow.appendChild(urlLab);
    wrap.appendChild(urlRow);

    // File row
    const fileRow = document.createElement('div');
    fileRow.hidden = true;
    const fileLab = document.createElement('label');
    fileLab.append('File');
    fileLab.appendChild(document.createElement('br'));
    const fileInput = document.createElement('input');
    fileInput.type = 'text';
    fileInput.readOnly = true;
    fileInput.style.width = '80%';
    fileInput.value = obj.link?.kind === 'file' ? obj.link.path : '';
    const filePick = document.createElement('button');
    filePick.type = 'button';
    filePick.textContent = 'Choose…';
    filePick.addEventListener('click', async () => {
      const { pickPath } = await import('../../file-picker.js');
      const p = await pickPath({ mode: 'open' });
      if (p) fileInput.value = p;
    });
    fileLab.appendChild(fileInput);
    fileLab.appendChild(filePick);
    fileRow.appendChild(fileLab);
    wrap.appendChild(fileRow);

    const syncRows = () => {
      urlRow.hidden  = linkSel.value !== 'url';
      fileRow.hidden = linkSel.value !== 'file';
    };
    linkSel.addEventListener('change', syncRows);
    syncRows();

    const ok = await customDialog({ title: 'Button', body: wrap, okLabel: 'OK', cancelLabel: 'Cancel' });
    if (!ok) return;
    obj.label = labelInput.value;
    if (linkSel.value === 'url') {
      obj.link = { kind: 'url', url: urlInput.value };
    } else if (linkSel.value === 'file') {
      obj.link = { kind: 'file', path: fileInput.value };
    } else {
      obj.link = parseLinkKey(linkSel.value);
    }
    rerender();
    scheduleSave(win);
  }

  function linkToKey(link) {
    if (!link) return 'rel:next';
    if (link.kind === 'rel')  return 'rel:' + link.dir;
    if (link.kind === 'card') return 'card:' + link.index;
    if (link.kind === 'url')  return 'url';
    if (link.kind === 'file') return 'file';
    return 'rel:next';
  }
  function parseLinkKey(key) {
    if (key.startsWith('rel:'))  return { kind: 'rel', dir: key.slice(4) };
    if (key.startsWith('card:')) return { kind: 'card', index: Number(key.slice(5)) };
    return { kind: 'rel', dir: 'next' };
  }

  // Delete / Backspace removes current selection (but not while editing text).
  win.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (!selectedId) return;
    if (e.target.closest('[contenteditable="true"]')) return;
    const card = currentCard();
    card.objects = card.objects.filter(o => o.id !== selectedId);
    select(null);
    rerender();
    scheduleSave(win);
  });

  function onCardChange() { select(null); }

  return { setTool, rerender, select, onCardChange };
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function imgDimensions(src) {
  return new Promise(resolve => {
    const i = new Image();
    i.onload  = () => resolve({ w: i.naturalWidth, h: i.naturalHeight });
    i.onerror = () => resolve({ w: 200, h: 150 });
    i.src = src;
  });
}
