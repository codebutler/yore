// <cb-dock-icon data-target="dock-x" label="ABOUT" empty>
// Stamps <cb-dock-icon-window/> + <span class="cb-dock-icon-label">…</span>
// on first connect and wires its click to restoreWindow(target).
// `empty` attribute → collapsed slot for windows that are currently open.
// `morphing` attribute → mid-animation, contents hidden.

import { restoreWindow } from '../dock.js';

class CbDockIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;

    const label = this.getAttribute('label') || '';

    const inner = document.createElement('cb-dock-icon-window');
    this.appendChild(inner);

    const labelEl = document.createElement('span');
    labelEl.className = 'cb-dock-icon-label';
    labelEl.textContent = label;
    this.appendChild(labelEl);

    this.addEventListener('click', () => {
      const id = this.dataset.target;
      if (id) restoreWindow(id);
    });
  }
}

customElements.define('cb-dock-icon', CbDockIcon);
customElements.define('cb-dock-icon-window', class extends HTMLElement {});
customElements.define('cb-dock', class extends HTMLElement {});
