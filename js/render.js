// Renderers that turn data (js/data/*.js) into DOM inside the empty window
// shells declared in index.html. Each function targets a specific
// container by id; if the container is missing, the renderer is a no-op.
// All DOM construction is explicit createElement + textContent — never
// innerHTML — and SVG icons are emitted as <cb-icon name="..."> custom
// elements.

import { contactItems } from './data/contact.js';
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

function svgFileTile({ icon, label, href = '#', external = false }) {
  const a = el('a', { class: 'file-tile' });
  a.setAttribute('href', href);
  if (external) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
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

// Orchestrator --------------------------------------------------------------

export function renderAll() {
  renderContact();
}
