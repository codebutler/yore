// Timeline filter buttons, show-more reveal of hidden items, and the
// animated entry counter in the statusbar. Also owns the window mount
// (toolbar + scrollable list + statusbar).

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

let win = null;
let counterAnim = null;

export function isTimelineVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'Timeline', minimized: true, startClosed: true,
    body: () => loadTemplate('templates/shells.html', 'tpl-timeline'),
  }).then(w => { win = w; });
  return mountPromise;
}

export async function showTimeline() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hideTimeline() {
  if (win) hideWindowGroup(win);
}

function animateCounter(el, target) {
  if (counterAnim) clearInterval(counterAnim);
  const cur = parseInt(el.textContent, 10) || 0;
  if (cur === target) {
    el.textContent = target + ' entries';
    return;
  }
  const step = target > cur ? 1 : -1;
  let val = cur;
  counterAnim = setInterval(() => {
    val += step;
    el.textContent = val + ' entries';
    if (val === target) {
      clearInterval(counterAnim);
      counterAnim = null;
    }
  }, 30);
}

export function applyFilters() {
  const activeTypes = new Set(
    [...document.querySelectorAll('.filter-btn.active')].map(b => b.dataset.filter)
  );
  let visibleCount = 0;
  document.querySelectorAll('.timeline-item').forEach(item => {
    const types = [...item.querySelectorAll('.card-tag')].map(t => t.dataset.type);
    const hidden = !types.some(t => activeTypes.has(t));
    item.classList.toggle('filtered', hidden);
    const isHiddenByDefault = item.classList.contains('hidden-by-default');
    const inShowAll = item.closest('.timeline')?.classList.contains('show-all');
    if (!hidden && (!isHiddenByDefault || inShowAll)) visibleCount++;
  });
  document.querySelectorAll('.timeline-group').forEach(group => {
    const tl = group.closest('.timeline');
    const inShowAll = tl?.classList.contains('show-all');
    const items = [...group.querySelectorAll('.timeline-item')];
    const visibleItems = items.filter(item => {
      if (item.classList.contains('filtered')) return false;
      if (item.classList.contains('hidden-by-default') && !inShowAll) return false;
      return true;
    });
    const hasShowMore = !!group.querySelector('.show-more-row');
    group.classList.toggle('filtered', visibleItems.length === 0 && !hasShowMore);
    group.classList.toggle('all-hidden', visibleItems.length === 0);
  });
  const statusbar = document.getElementById('timeline-statusbar');
  if (statusbar) animateCounter(statusbar, visibleCount);
}

export function initTimeline() {
  // Insert "show more" rows before any hidden timeline items
  document.querySelectorAll('.timeline').forEach(tl => {
    const hiddenItems = [...tl.querySelectorAll('.timeline-item.hidden-by-default')];
    if (hiddenItems.length === 0) return;
    const firstHidden = hiddenItems[0];
    const row = document.createElement('div');
    row.className = 'show-more-row';
    row.textContent = '+ show more';
    row.onclick = () => {
      const showing = tl.classList.toggle('show-all');
      row.textContent = showing ? '— show less' : '+ show more';
      applyFilters();
    };
    firstHidden.parentNode.insertBefore(row, firstHidden);
  });

  // Wrap adjacent card-tags in a row container
  document.querySelectorAll('.timeline-body').forEach(body => {
    const tags = [...body.querySelectorAll(':scope > .card-tag')];
    if (tags.length === 0) return;
    const wrap = document.createElement('div');
    wrap.className = 'card-tags';
    body.insertBefore(wrap, tags[0]);
    tags.forEach(t => wrap.appendChild(t));
  });

  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('active');
      applyFilters();
    });
  });

  applyFilters();
}
