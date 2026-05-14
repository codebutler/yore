// <cb-icon name="github" variant="tile|card"> — renders one of the named
// SVG icons from js/data/icons.js. Light DOM (so existing CSS targeting
// .file-tile-img / .card-icon continues to apply) and stamped once on
// `connectedCallback`. Path data is set via attribute manipulation, never
// via innerHTML.

import { ICONS } from '../data/icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function parsePathChildren(serialized, parent) {
  // The icon entries in data/icons.js are strings like:
  //   <path fill="..." d="..."/><path .../>
  // Parse them into real SVG <path> nodes attached to `parent`. Using a
  // throwaway <svg> + setAttribute keeps us out of innerHTML on production
  // DOM nodes — we only build SVG elements.
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${SVG_NS}">${serialized}</svg>`, 'image/svg+xml'
  );
  for (const child of [...doc.documentElement.children]) {
    parent.appendChild(child);
  }
}

class CbIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;

    const name = this.getAttribute('name');
    if (!name || !ICONS[name]) return;

    // Entries are either a path-data string (legacy 16×16 brand glyphs)
    // or an object { vb, path } when the icon has a different intrinsic
    // viewBox (Pixelarticons paths are 24×24).
    const entry = ICONS[name];
    const isObj = typeof entry === 'object';
    const viewBox = isObj ? entry.vb : '0 0 16 16';
    const pathSrc = isObj ? entry.path : entry;

    const variant = this.getAttribute('variant') || 'tile';
    const cls = variant === 'card' ? 'card-icon mono' : 'file-tile-img';

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('viewBox', viewBox);
    // Pixelarticons paths omit a per-path `fill` and rely on the root
    // SVG `fill="currentColor"`. Set it here so both legacy and
    // Pixelarticons entries paint with the surrounding text color.
    svg.setAttribute('fill', 'currentColor');
    parsePathChildren(pathSrc, svg);
    this.appendChild(svg);
  }
}

customElements.define('cb-icon', CbIcon);
