// Renderers that turn data (js/data/*.js) into DOM inside the empty window
// shells declared in index.html. Each function targets a specific
// container by id; if the container is missing, the renderer is a no-op.
// All DOM construction is explicit createElement + textContent — never
// innerHTML — and SVG icons are emitted as <cb-icon name="..."> custom
// elements.

import { aboutParagraphs } from './data/about.js';
import { contactItems } from './data/contact.js';
import { workCurrent, workArchive } from './data/work.js';
import { projectsCurrent, projectsArchive } from './data/projects.js';
import { timelineGroups } from './data/timeline.js';
import { showArchive, hideArchive } from './windows.js';
import { restoreWindow } from './window-actions.js';
import './components/cb-icon.js';

// Small DOM-construction helpers -------------------------------------------

function el(tag, props = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'html') throw new Error('html prop not allowed in el()');
    else if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k.startsWith('data-')) e.setAttribute(k, v);
    else if (v === true) e.setAttribute(k, '');
    else if (v != null && v !== false) e.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
}

function cbIcon(name, variant) {
  const icon = document.createElement('cb-icon');
  icon.setAttribute('name', name);
  if (variant) icon.setAttribute('variant', variant);
  return icon;
}

// About paragraphs ---------------------------------------------------------
//
// Paragraph bodies are HTML strings with inline links + <strong> + inline
// company icons. Parse each through DOMParser into a fresh <p> rather than
// touching innerHTML on the live document.

function buildParagraph(htmlSource) {
  const p = document.createElement('p');
  const wrap = new DOMParser().parseFromString(`<p>${htmlSource}</p>`, 'text/html');
  const src = wrap.body.firstElementChild;
  while (src.firstChild) p.appendChild(src.firstChild);
  return p;
}

export function renderAbout() {
  const host = document.getElementById('about-body');
  if (!host) return;
  for (const paraHtml of aboutParagraphs) {
    host.appendChild(buildParagraph(paraHtml));
  }
}

// File-grid tile builders --------------------------------------------------

function imgTile({ img, label, year, rounded }) {
  const a = el('a', { class: 'file-tile', href: '#' });
  a.appendChild(el('img', {
    class: rounded ? 'file-tile-img rounded' : 'file-tile-img',
    src: img,
    alt: '',
  }));
  a.appendChild(el('span', { class: 'file-tile-label', text: label }));
  if (year) a.appendChild(el('span', { class: 'file-tile-year', text: year }));
  return a;
}

function svgFileTile({ icon, label, href = '#', external = false, action = '' }) {
  const a = el('a', { class: 'file-tile' });
  a.setAttribute('href', href);
  if (external) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
  if (action) a.setAttribute('data-action', action);
  a.appendChild(cbIcon(icon));
  a.appendChild(el('span', { class: 'file-tile-label', text: label }));
  return a;
}

// Contact -------------------------------------------------------------------

export function renderContact() {
  const host = document.getElementById('contact-grid');
  if (!host) return;
  for (const item of contactItems) {
    host.appendChild(svgFileTile({
      icon: item.icon,
      label: item.label,
      href: item.href,
      external: true,
    }));
  }
}

// Work / Projects (with archive toggle) ------------------------------------

function renderArchivablePair(currentHostId, archiveHostId, statusHostId, current, archive) {
  const cur = document.getElementById(currentHostId);
  const arc = document.getElementById(archiveHostId);
  if (cur) {
    current.forEach(item => cur.appendChild(imgTile(item)));
    cur.appendChild(svgFileTile({ icon: 'archive', label: 'Archive', action: 'show-archive' }));
  }
  if (arc) {
    arc.appendChild(svgFileTile({ icon: 'back', label: 'Back', action: 'hide-archive' }));
    archive.forEach(item => arc.appendChild(imgTile(item)));
  }
  const status = document.getElementById(statusHostId);
  if (status) {
    while (status.firstChild) status.removeChild(status.firstChild);
    status.appendChild(el('span', {
      class: 'status-current',
      text: `${current.length} item${current.length === 1 ? '' : 's'}`,
    }));
    status.appendChild(el('span', {
      class: 'status-archive',
      text: `${archive.length} item${archive.length === 1 ? '' : 's'}`,
    }));
  }
}

export function renderWork() {
  renderArchivablePair('work-current', 'work-archive', 'work-status', workCurrent, workArchive);
}

export function renderProjects() {
  renderArchivablePair('projects-current', 'projects-archive', 'projects-status', projectsCurrent, projectsArchive);
}

// Archive show/hide action wiring ------------------------------------------

export function wireArchiveActions() {
  document.querySelectorAll('[data-action="show-archive"]').forEach(t => {
    t.addEventListener('click', (e) => { e.preventDefault(); showArchive(t); });
  });
  document.querySelectorAll('[data-action="hide-archive"]').forEach(t => {
    t.addEventListener('click', (e) => { e.preventDefault(); hideArchive(t); });
  });
}

// "I'd love to hear from you" → opens Contact ------------------------------

export function wireAboutLinks() {
  document.querySelectorAll('a[data-restore]').forEach(a => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      restoreWindow(a.dataset.restore);
    });
  });
}

// Timeline ------------------------------------------------------------------

function timelineCardIcon(item) {
  if (item.img) {
    return el('img', {
      class: item.rounded ? 'card-icon mono rounded' : 'card-icon mono',
      src: item.img,
      alt: '',
    });
  }
  if (item.icon) return cbIcon(item.icon, 'card');
  return null;
}

function timelineItemEl(item) {
  const isPost = item.kind === 'post';
  const classes = ['timeline-item'];
  if (isPost) classes.push('post');
  if (item.hidden) classes.push('hidden-by-default');

  const a = el('a', { class: classes.join(' ') });
  a.setAttribute('href', item.href || '#');
  if (item.external) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }

  const body = el('div', { class: 'timeline-body' });

  const header = el('div', { class: 'card-header' });
  const icon = timelineCardIcon(item);
  if (icon) header.appendChild(icon);
  header.appendChild(el('span', { class: 'card-title', text: item.title }));
  body.appendChild(header);

  if (item.desc) body.appendChild(el('span', { class: 'card-desc', text: item.desc }));

  for (const t of item.tags || []) {
    const tag = el('span', { class: 'card-tag', text: t.label });
    tag.setAttribute('data-type', t.type);
    body.appendChild(tag);
  }

  a.appendChild(body);
  return a;
}

export function renderTimeline() {
  const host = document.getElementById('timeline-list');
  if (!host) return;
  for (const group of timelineGroups) {
    const g = el('div', { class: 'timeline-group' });
    g.appendChild(el('span', { class: 'timeline-year', text: group.year }));
    for (const item of group.items) g.appendChild(timelineItemEl(item));
    host.appendChild(g);
  }
  const total = timelineGroups.reduce(
    (acc, g) => acc + g.items.filter(i => !i.hidden).length, 0
  );
  const status = document.getElementById('timeline-statusbar');
  if (status) status.textContent = `${total} entries`;
}

// Orchestrator --------------------------------------------------------------

export function renderAll() {
  renderAbout();
  renderContact();
  renderWork();
  renderProjects();
  renderTimeline();
  wireArchiveActions();
  wireAboutLinks();
}
