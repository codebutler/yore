// <cb-share-status> — collaborative-session status indicator for the
// statusbar. Renders a people glyph + a short state label so every
// shareable app (Text, Paint, …) shows session state the same way.
//
//   const st = win.querySelector('cb-share-status');
//   st.set({ role: 'host', state: 'connected', memberCount: 3 });
//   st.clear(); // hide when not sharing
//
// Labels:
//   host                → "Sharing · N here"
//   peer + connecting   → "Connecting…"
//   peer + connected    → "Connected · N here"
//   peer + disconnected → "Disconnected"
//
// Driven entirely by set()/clear() — no attributes to wire by hand.
// State emphasis (dim while connecting, prominent when disconnected)
// lives in css/cb-share-status.css via the data-state attribute.

class CbShareStatus extends HTMLElement {
  _build() {
    if (this._glyph) return;
    this.hidden = true;
    this._glyph = document.createElement('span');
    this._glyph.className = 'px-icon px-users';
    this._glyph.setAttribute('aria-hidden', 'true');
    this._label = document.createElement('span');
    this._label.className = 'cb-share-status-label';
    this.append(this._glyph, this._label);
  }

  connectedCallback() { this._build(); }

  /** @param {{ role?: 'host'|'peer', state?: string, memberCount?: number, hostName?: string }} opts */
  set(opts = {}) {
    this._build();
    const { role = 'host', state = 'connected', memberCount = 1, hostName = '' } = opts;
    const here = `${memberCount} here`;
    let text;
    if (role === 'host') text = `Sharing · ${here}`;
    else if (state === 'connecting') text = 'Connecting…';
    else if (state === 'connected') text = hostName ? `hosted by ${hostName} ✓ · ${here}` : `Connected · ${here}`;
    else text = 'Disconnected';
    this._label.textContent = text;
    this.dataset.state = role === 'host' ? 'hosting' : state;
    this.hidden = false;
  }

  clear() {
    this.hidden = true;
    this.removeAttribute('data-state');
  }
}

customElements.define('cb-share-status', CbShareStatus);
