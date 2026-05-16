// Renderers that turn data (js/data/*.js) into DOM inside the empty window
// shells declared in index.html. Each function targets a specific
// container by id; if the container is missing, the renderer is a no-op.
// All DOM construction is explicit createElement + textContent — never
// innerHTML — and SVG icons are emitted as <cb-icon name="..."> custom
// elements.

import { contactItems } from './data/contact.js';
import { workCurrent, workArchive } from './data/work.js';
import { projectsCurrent, projectsArchive } from './data/projects.js';
import { showArchive, hideArchive } from './windows.js';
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

// Orchestrator --------------------------------------------------------------

export function renderAll() {
  renderContact();
  renderWork();
  renderProjects();
  wireArchiveActions();
}
