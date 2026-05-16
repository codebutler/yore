// Blueprint — a Storybook-style catalog of every UI primitive used by
// the desktop. Two-pane layout (sidebar nav + scrolling content) inside
// one cb-window. Stories are data + render fns; add a new entry to
// STORIES below and it shows up in the sidebar automatically.
//
// Icon stories enumerate live from CSS (every `.px-*` rule that defines
// `--icon`) so adding a new icon class anywhere in icons.css makes it
// appear here without an edit.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { ICONS } from '../../data/icons.js';

let win = null;
let mountPromise = null;
let demoWin = null;        // single "Preview" demo window — replaced on each click

export function isBlueprintVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

export async function showBlueprint() {
  if (!mountPromise) mountPromise = init();
  await mountPromise;
  showWindowGroup(win);
}

export function hideBlueprint() {
  if (win) hideWindowGroup(win);
}

async function init() {
  win = await mountApp({
    title: 'Blueprint',
    minimized: true,
    resizeY: true,
    body: buildBody,
  });
  // Wire up scroll-spy after the window is mounted so the IntersectionObserver
  // sees real layout.
  wireScrollSpy();
}

// ── Layout ────────────────────────────────────────────────────────────

function buildBody() {
  const root = document.createElement('div');
  root.className = 'cb-bp';

  const nav = document.createElement('nav');
  nav.className = 'cb-bp-nav';
  root.appendChild(nav);

  const main = document.createElement('main');
  main.className = 'cb-bp-main';
  root.appendChild(main);

  for (const story of STORIES) {
    // <button> not <a href="#…"> — anchors leak a '#' into the URL even
    // when our click handler preventDefaults, and cb-window's
    // activation logic swallows the first body click when inactive
    // (which would swallow the click handler entirely). Listening on
    // mousedown sidesteps that swallow.
    const link = document.createElement('button');
    link.type = 'button';
    link.dataset.bpTarget = story.id;
    link.textContent = story.title;
    link.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const section = main.querySelector('#bp-' + story.id);
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    nav.appendChild(link);

    const section = document.createElement('section');
    section.id = 'bp-' + story.id;
    section.className = 'cb-bp-section';

    const h2 = document.createElement('h2');
    h2.textContent = story.title;
    section.appendChild(h2);

    if (story.description) {
      const desc = document.createElement('p');
      desc.className = 'cb-bp-section-desc';
      desc.textContent = story.description;
      section.appendChild(desc);
    }

    try { story.render(section); }
    catch (e) { console.error('[blueprint]', story.id, 'render failed:', e); }

    main.appendChild(section);
  }

  return root;
}

function wireScrollSpy() {
  if (!win) return;
  const main = win.querySelector('.cb-bp-main');
  const nav = win.querySelector('.cb-bp-nav');
  if (!main || !nav) return;
  const navLinks = new Map();
  for (const a of nav.querySelectorAll('[data-bp-target]')) {
    navLinks.set(a.dataset.bpTarget, a);
  }
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const id = e.target.id.replace(/^bp-/, '');
      for (const a of navLinks.values()) a.classList.remove('is-active');
      navLinks.get(id)?.classList.add('is-active');
    }
  }, { root: main, rootMargin: '-10% 0px -70% 0px', threshold: 0 });
  for (const section of main.querySelectorAll('.cb-bp-section')) observer.observe(section);
}

// ── Tiny DOM helpers ──────────────────────────────────────────────────

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v === false || v == null) { /* skip */ }
    else e.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
}

function story(title, demoModifier, ...demoChildren) {
  const block = el('div', { class: 'cb-bp-story' });
  block.appendChild(el('div', { class: 'cb-bp-story-title', text: title }));
  const demo = el('div', { class: 'cb-bp-story-demo ' + (demoModifier || '') });
  for (const c of demoChildren) if (c) demo.appendChild(c);
  block.appendChild(demo);
  return block;
}

function storyWithDesc(title, desc, demoModifier, ...demoChildren) {
  const block = el('div', { class: 'cb-bp-story' });
  block.appendChild(el('div', { class: 'cb-bp-story-title', text: title }));
  block.appendChild(el('div', { class: 'cb-bp-story-desc', text: desc }));
  const demo = el('div', { class: 'cb-bp-story-demo ' + (demoModifier || '') });
  for (const c of demoChildren) if (c) demo.appendChild(c);
  block.appendChild(demo);
  return block;
}

function kbd(text) { return el('span', { class: 'cb-bp-kbd', text }); }

function item(child, label) {
  const wrap = el('div', { class: 'cb-bp-item' });
  wrap.appendChild(child);
  if (label) wrap.appendChild(el('div', { class: 'cb-bp-item-label', text: label }));
  return wrap;
}

// ── Stories ───────────────────────────────────────────────────────────

const STORIES = [
  {
    id: 'windows',
    title: 'Windows',
    description: 'The cb-window element with its variant attributes. Each Preview button spawns a real demo window — re-clicking replaces the previous one. Close via the × in the title bar.',
    render(section) {
      const variants = [
        { label: 'Default (resizable, x+y)', desc: 'No attributes — fully resizable.', manifest: { title: 'Demo: default' } },
        { label: 'resize-y',                 desc: 'Vertical resize only.',            manifest: { title: 'Demo: resize-y', resizeY: true } },
        { label: 'no-resize',                desc: 'Fixed size; corner handle hidden.', manifest: { title: 'Demo: no-resize', noResize: true } },
        { label: 'label + label-suffix',     desc: 'Custom titlebar label with secondary suffix.', manifest: { title: 'Demo: label', label: 'PRIMARY', labelSuffix: ' / SECONDARY' } },
        { label: 'minimized',                desc: 'Starts hidden; would be restored from a dock icon.', manifest: { title: 'Demo: minimized', minimized: true } },
      ];
      for (const v of variants) {
        section.appendChild(storyWithDesc(v.label, v.desc, '',
          el('button', {
            class: 'cb-aim-button',
            onClick: () => previewWindow(v.manifest),
          }, 'Preview'),
          kbd(JSON.stringify(v.manifest)),
        ));
      }
    },
  },
  {
    id: 'chrome',
    title: 'Window chrome',
    description: 'The small built-in pieces that make up a cb-window. cb-close and cb-collapse are position: absolute, so they\'re wrapped in a relatively-positioned host to scope them — otherwise they\'d float to the top-left of whatever positioned ancestor they find.',
    render(section) {
      // pointer-events: none keeps the demo inert — otherwise clicking
      // cb-close inside the Blueprint window would minimize the
      // Blueprint window (cb-close walks up to .closest('cb-window')).
      const hostStyle = 'position: relative; width: 64px; height: 22px; border: 1px solid rgb(var(--c-accent)/.25); background: rgb(var(--c-accent)/.04); pointer-events: none;';
      const closeHost = el('div', { style: hostStyle });
      closeHost.appendChild(el('cb-close'));
      section.appendChild(story('cb-close', '', closeHost));

      const collapseHost = el('div', { style: hostStyle });
      collapseHost.appendChild(el('cb-collapse'));
      section.appendChild(story('cb-collapse', '', collapseHost));

      section.appendChild(story('cb-toolbar', 'cb-bp-story-demo--block',
        (() => {
          const t = document.createElement('cb-toolbar');
          for (const lbl of ['Worked', 'Built', 'Wrote']) {
            t.appendChild(el('button', { class: 'filter-btn active', text: lbl }));
          }
          return t;
        })(),
      ));
      section.appendChild(story('cb-statusbar', 'cb-bp-story-demo--block',
        Object.assign(document.createElement('cb-statusbar'), { textContent: '15 entries' }),
      ));
    },
  },
  {
    id: 'dock',
    title: 'Dock',
    description: 'The dock at the bottom of the screen is a row of cb-dock-icons; each app gets one. Shown here are the icon states.',
    render(section) {
      section.appendChild(story('Filled', '',
        item((() => { const d = document.createElement('cb-dock-icon'); d.setAttribute('label', 'DEMO'); return d; })(), 'normal'),
        item((() => { const d = document.createElement('cb-dock-icon'); d.setAttribute('label', 'EMPTY'); d.setAttribute('empty', ''); return d; })(), 'empty'),
        item((() => { const d = document.createElement('cb-dock-icon'); d.setAttribute('label', 'MORPH'); d.setAttribute('morphing', ''); return d; })(), 'morphing'),
      ));
    },
  },
  {
    id: 'buttons',
    title: 'Buttons',
    description: 'Every button class. All also have hover (pointer over) and active (pressed) states; try them with a mouse.',
    render(section) {
      section.appendChild(story('<button> (browser default, app-themed)', '',
        el('button', { text: 'Default' }),
        el('button', { disabled: true, text: 'Disabled' }),
      ));
      section.appendChild(story('.cb-aim-button', '',
        el('button', { class: 'cb-aim-button', text: 'Action' }),
        el('button', { class: 'cb-aim-button', disabled: true, text: 'Disabled' }),
      ));
      section.appendChild(story('.cb-aim-actionbtn (icon + label)', '',
        (() => { const b = el('button', { class: 'cb-aim-actionbtn', title: 'Send' });
          b.appendChild(el('span', { class: 'px-icon px-icon-lg px-send' }));
          b.appendChild(el('span', { text: 'Send' }));
          return b; })(),
        (() => { const b = el('button', { class: 'cb-aim-actionbtn cb-aim-actionbtn-primary', title: 'Primary' });
          b.appendChild(el('span', { class: 'px-icon px-icon-lg px-zap' }));
          b.appendChild(el('span', { text: 'Primary' }));
          return b; })(),
      ));
      section.appendChild(story('.cb-aim-tool (toolbar)', '',
        (() => { const b = el('button', { class: 'cb-aim-tool', title: 'Bold' }); b.appendChild(el('span', { class: 'px-icon px-bold-solid' })); return b; })(),
        (() => { const b = el('button', { class: 'cb-aim-tool active', title: 'Active' }); b.appendChild(el('span', { class: 'px-icon px-italics-solid' })); return b; })(),
      ));
      section.appendChild(story('.player-btn / .player-mini-btn', '',
        (() => { const b = el('button', { class: 'player-btn', title: 'Play' }); b.appendChild(el('span', { class: 'px-icon px-play' })); return b; })(),
        (() => { const b = el('button', { class: 'player-mini-btn', title: 'Settings' }); b.appendChild(el('span', { class: 'px-icon px-settings-cog' })); return b; })(),
        (() => { const b = el('button', { class: 'player-mini-btn player-mini-btn--toggle', title: 'Shuffle' }); b.appendChild(el('span', { class: 'px-icon px-shuffle' })); return b; })(),
        (() => { const b = el('button', { class: 'player-mini-btn player-mini-btn--toggle is-active', title: 'Repeat (active)' }); b.appendChild(el('span', { class: 'px-icon px-repeat' })); return b; })(),
      ));
      section.appendChild(story('.calc-key variants', '',
        el('button', { class: 'calc-key', text: '7' }),
        el('button', { class: 'calc-key calc-key--op', text: '×' }),
        el('button', { class: 'calc-key calc-key--eq', text: '=' }),
        el('button', { class: 'calc-key calc-key--wide', text: '0' }),
      ));
      section.appendChild(story('.filter-btn', '',
        el('button', { class: 'filter-btn', text: 'Inactive' }),
        el('button', { class: 'filter-btn active', text: 'Active' }),
      ));
    },
  },
  {
    id: 'inputs',
    title: 'Inputs',
    description: 'Form controls. The app sets global defaults in css/base.css so every input across apps looks the same unless overridden.',
    render(section) {
      section.appendChild(story('Text / password / number', '',
        el('input', { type: 'text', placeholder: 'Text input' }),
        el('input', { type: 'password', placeholder: 'Password' }),
        el('input', { type: 'number', placeholder: '0' }),
        el('input', { type: 'text', disabled: true, placeholder: 'Disabled' }),
      ));
      section.appendChild(story('Textarea', 'cb-bp-story-demo--block',
        el('textarea', { rows: '3', placeholder: 'Multiline…' }),
      ));
      section.appendChild(story('Select', '',
        (() => { const s = el('select');
          for (const o of ['Available', 'Away', 'Idle', 'Invisible']) s.appendChild(el('option', { text: o }));
          return s; })(),
      ));
      section.appendChild(story('Color', '',
        el('input', { type: 'color', value: '#4a90ff' }),
      ));
      section.appendChild(story('Range', '',
        el('input', { type: 'range', min: '0', max: '100', value: '40' }),
        el('input', { type: 'range', min: '0', max: '100', value: '70', class: 'player-slider' }),
      ));
      section.appendChild(story('Checkbox / Radio', '',
        (() => { const l = el('label'); l.appendChild(el('input', { type: 'checkbox', checked: true })); l.appendChild(document.createTextNode(' Checked')); return l; })(),
        (() => { const l = el('label'); l.appendChild(el('input', { type: 'checkbox' })); l.appendChild(document.createTextNode(' Unchecked')); return l; })(),
        (() => { const l = el('label'); l.appendChild(el('input', { type: 'radio', name: 'bp-radio', checked: true })); l.appendChild(document.createTextNode(' Yes')); return l; })(),
        (() => { const l = el('label'); l.appendChild(el('input', { type: 'radio', name: 'bp-radio' })); l.appendChild(document.createTextNode(' No')); return l; })(),
      ));
    },
  },
  {
    id: 'icons',
    title: 'Icons',
    description: 'Two systems coexist: the cb-icon registry (js/data/icons.js, used for file tiles and timeline items) and the .px-icon mask classes (css/icons.css, sized to 1em by default). Pixelarticons first, HackerNoon when Pixelarticons lacks the icon.',
    render(section) {
      // cb-icon registry
      const regBlock = el('div', { class: 'cb-bp-story' });
      regBlock.appendChild(el('div', { class: 'cb-bp-story-title', text: 'cb-icon registry (js/data/icons.js)' }));
      const regGrid = el('div', { class: 'cb-bp-icon-grid' });
      for (const name of Object.keys(ICONS)) {
        const cell = el('div', { class: 'cb-bp-icon-cell' });
        const ic = document.createElement('cb-icon');
        ic.setAttribute('name', name);
        cell.appendChild(ic);
        cell.appendChild(el('div', { class: 'cb-bp-icon-name', text: name }));
        regGrid.appendChild(cell);
      }
      regBlock.appendChild(regGrid);
      section.appendChild(regBlock);

      // .px-icon mask classes — enumerated from CSS rules at runtime
      const maskBlock = el('div', { class: 'cb-bp-story' });
      maskBlock.appendChild(el('div', { class: 'cb-bp-story-title', text: '.px-icon mask classes (css/icons.css)' }));
      maskBlock.appendChild(el('div', { class: 'cb-bp-story-desc', text: 'Enumerated live from document.styleSheets — any new .px-X class with --icon set appears automatically.' }));
      const maskGrid = el('div', { class: 'cb-bp-icon-grid' });
      const found = collectPxIconClasses().sort();
      for (const cls of found) {
        const cell = el('div', { class: 'cb-bp-icon-cell' });
        const ic = el('span', { class: 'px-icon ' + cls });
        cell.appendChild(ic);
        cell.appendChild(el('div', { class: 'cb-bp-icon-name', text: '.' + cls }));
        maskGrid.appendChild(cell);
      }
      maskBlock.appendChild(maskGrid);
      section.appendChild(maskBlock);
    },
  },
  {
    id: 'file-tiles',
    title: 'File tiles',
    description: 'The clickable grid items used by Work / Projects / Contact windows.',
    render(section) {
      section.appendChild(story('img-tile + label + year', '',
        makeTile({ label: 'Sample', year: '2024', useIcon: 'github' }),
        makeTile({ label: 'Rounded', year: '2022', useIcon: 'linkedin', rounded: true }),
      ));
    },
  },
  {
    id: 'status',
    title: 'Status & feedback',
    description: 'Small UI indicators used in chat + elsewhere.',
    render(section) {
      section.appendChild(story('Status dots', '',
        item(el('span', { class: 'cb-aim-status-dot cb-aim-status-green' }), 'available'),
        item(el('span', { class: 'cb-aim-status-dot cb-aim-status-yellow' }), 'away / idle'),
        item(el('span', { class: 'cb-aim-status-dot cb-aim-status-gray' }), 'invisible / offline'),
      ));
      section.appendChild(story('Warn badges', '',
        el('span', { class: 'cb-aim-warn-badge', text: '10%' }),
        el('span', { class: 'cb-aim-warn-badge', text: '40%' }),
        el('span', { class: 'cb-aim-warn-badge', text: '80%' }),
      ));
      section.appendChild(story('Room count', '',
        el('span', { class: 'cb-aim-room-count', text: '(3)' }),
        el('span', { class: 'cb-aim-room-count', text: '(127)' }),
      ));
      section.appendChild(story('Progress bar', 'cb-bp-story-demo--block', (() => {
        const wrap = el('div', { class: 'cb-aim-progressbar' });
        wrap.appendChild(el('div', { class: 'cb-aim-progressbar-fill', style: 'width: 65%' }));
        return wrap;
      })()));
    },
  },
  {
    id: 'menus',
    title: 'Menus & toolbars',
    description: 'Popup context menus and toolbar containers. Shown statically — these would normally appear in response to user action.',
    render(section) {
      section.appendChild(story('.cb-context-menu', 'cb-bp-story-demo--block', (() => {
        const m = el('div', { class: 'cb-context-menu', style: 'position: static; box-shadow: none;' });
        m.appendChild(el('div', { class: 'cb-context-menu-header', text: 'APPS' }));
        m.appendChild(el('div', { class: 'cb-context-menu-item', text: 'Player' }));
        m.appendChild(el('div', { class: 'cb-context-menu-item is-current', text: 'Calculator' }));
        m.appendChild(el('div', { class: 'cb-context-menu-item is-highlighted', text: 'Notes' }));
        m.appendChild(el('div', { class: 'cb-context-menu-header', text: 'TOYS' }));
        m.appendChild(el('div', { class: 'cb-context-menu-item', text: 'Matrix' }));
        m.appendChild(el('div', { class: 'cb-context-menu-item', text: 'Conway' }));
        return m;
      })()));
    },
  },
  {
    id: 'chat',
    title: 'Chat',
    description: 'IM / chat-room message rows and supporting glyphs.',
    render(section) {
      section.appendChild(story('Message rows', 'cb-bp-story-demo--col', (() => {
        const wrap = el('div', { style: 'display: flex; flex-direction: column; gap: 4px;' });
        const sys = el('div', { class: 'cb-aim-msg-system', text: '— Conversation started —' });
        wrap.appendChild(sys);
        for (const [cls, who, body, state] of [
          ['cb-aim-msg-other', 'Trillian', 'hello there', null],
          ['cb-aim-msg-self', 'codebutler', 'hi! how are you', 'read'],
          ['cb-aim-msg-other', 'Trillian', 'good, you?', null],
          ['cb-aim-msg-self', 'codebutler', 'great, just shipping things', 'delivered'],
          ['cb-aim-msg-self', 'codebutler', 'and a pending one', 'pending'],
        ]) {
          const row = el('div', { class: 'cb-aim-msg ' + cls });
          row.appendChild(el('span', { class: 'cb-aim-msg-who', text: who + ':' }));
          row.appendChild(document.createTextNode(' ' + body));
          if (state) {
            const r = el('span', { class: 'cb-aim-msg-receipt' });
            const ic = el('span', { class: 'px-icon ' + (
              state === 'read' ? 'px-check-double' :
              state === 'delivered' ? 'px-check' :
              state === 'pending' ? 'px-clock' :
              'px-more-h'
            )});
            r.appendChild(ic);
            row.appendChild(r);
          }
          wrap.appendChild(row);
        }
        return wrap;
      })()));
      section.appendChild(story('Room icons + op badge', '',
        item(el('span', { class: 'cb-aim-room-icon px-icon px-lock' }), 'private'),
        item(el('span', { class: 'cb-aim-room-icon px-icon px-hash' }), 'public'),
        item(el('span', { class: 'cb-aim-op-badge px-icon px-shield', title: 'Op' }), 'operator'),
      ));
    },
  },
  {
    id: 'player',
    title: 'Player',
    description: 'Music-player display + progress + playlist rows.',
    render(section) {
      for (const state of ['is-playing', 'is-paused', 'is-stopped']) {
        section.appendChild(story('.player-display-state.' + state, '', (() => {
          const wrap = el('div', { style: 'display: flex; align-items: center; gap: 8px;' });
          wrap.appendChild(el('span', { class: 'player-display-state ' + state }));
          wrap.appendChild(el('span', { text: state.replace('is-', '') }));
          return wrap;
        })()));
      }
      section.appendChild(story('.player-progress (0% / 50% / 100%)', 'cb-bp-story-demo--col', (() => {
        const wrap = el('div', { style: 'width: 220px; display: flex; flex-direction: column; gap: 6px;' });
        for (const w of ['0%', '50%', '100%']) {
          const p = el('div', { class: 'player-progress' });
          p.appendChild(el('div', { class: 'player-progress-fill', style: 'width: ' + w }));
          wrap.appendChild(p);
        }
        return wrap;
      })()));
      section.appendChild(story('Playlist row states', 'cb-bp-story-demo--block', (() => {
        const ol = el('ol', { class: 'player-playlist', style: 'max-width: 320px;' });
        for (const [n, title, mods] of [
          ['01', 'Sample track one', ''],
          ['02', 'Currently playing', 'is-current'],
          ['03', 'Loading…', 'is-loading'],
        ]) {
          const li = el('li', { class: 'player-playlist-item ' + mods });
          li.appendChild(el('span', { class: 'player-playlist-num', text: n }));
          li.appendChild(el('span', { class: 'player-playlist-title', text: title }));
          li.appendChild(el('span', { class: 'player-playlist-status' }));
          ol.appendChild(li);
        }
        return ol;
      })()));
    },
  },
  {
    id: 'saver',
    title: 'Saver',
    description: 'Layout primitives used by the Saver config window. (The lock prompt + black backdrop are intentionally CRT-styled regardless of theme, so they\'re described here rather than shown live.)',
    render(section) {
      section.appendChild(story('.saver-config-body sample', 'cb-bp-story-demo--block', (() => {
        const body = el('div', { class: 'saver-config-body', style: 'max-width: 320px;' });
        const row = el('div', { class: 'row' });
        row.appendChild(el('span', { text: 'Idle timeout' }));
        const sel = el('select');
        sel.appendChild(el('option', { text: '2 minutes' }));
        row.appendChild(sel);
        body.appendChild(row);
        const pool = el('div', { class: 'pool' });
        for (const name of ['Matrix', 'Starfield', 'Pipes']) {
          const lbl = el('label', { class: 'saver-row' });
          lbl.appendChild(el('input', { type: 'checkbox', checked: name !== 'Pipes' }));
          lbl.appendChild(el('input', { type: 'radio', name: 'bp-saver-preview' }));
          lbl.appendChild(el('span', { text: name }));
          pool.appendChild(lbl);
        }
        body.appendChild(pool);
        const btnRow = el('div', { class: 'row' });
        btnRow.appendChild(el('button', { text: 'Preview' }));
        body.appendChild(btnRow);
        return body;
      })()));
    },
  },
  {
    id: 'effects',
    title: 'Effects & misc',
    description: 'Animations + typography + the bits that didn\'t fit elsewhere.',
    render(section) {
      section.appendChild(story('.fade-in animation', '', (() => {
        const target = el('div', {
          class: 'fade-in visible',
          style: 'width: 120px; height: 60px; background: rgb(var(--c-accent) / 0.2); display: flex; align-items: center; justify-content: center;',
          text: 'Fading',
        });
        const btn = el('button', {
          text: 'Replay',
          onClick: () => {
            target.classList.remove('visible');
            // Force reflow so the next class-add re-runs the transition.
            void target.offsetWidth;
            target.classList.add('visible');
          },
        });
        const wrap = el('div', { style: 'display: flex; align-items: center; gap: 10px;' });
        wrap.appendChild(target);
        wrap.appendChild(btn);
        return wrap;
      })()));
      section.appendChild(story('Typography', 'cb-bp-story-demo--block', (() => {
        const wrap = el('div');
        wrap.appendChild(el('h2', { text: 'h2 — Workbench uppercase title' }));
        wrap.appendChild(el('div', { class: 'subtitle', text: '.subtitle — faded secondary text' }));
        const p = el('p');
        p.appendChild(document.createTextNode('Body text uses Cairo. Inline '));
        p.appendChild(el('a', { href: '#', text: 'links' }));
        p.appendChild(document.createTextNode(' get a dotted underline.'));
        wrap.appendChild(p);
        return wrap;
      })()));
    },
  },
];

// ── Helpers ───────────────────────────────────────────────────────────

function previewWindow(manifest) {
  if (demoWin && demoWin.isConnected) demoWin.remove();
  demoWin = null;
  mountApp({
    ...manifest,
    body: () => {
      const b = el('div', { class: 'cb-bp-fake-body', text: 'Demo window body. Resize / move / close me — the parent Blueprint stays open.' });
      return b;
    },
  }).then((w) => { demoWin = w; });
}

function makeTile({ label, year, useIcon, rounded }) {
  const a = el('a', { class: 'file-tile', href: '#', onClick: (e) => e.preventDefault() });
  const wrap = el('div', { class: 'file-tile-img-wrap' });
  const ic = document.createElement('cb-icon');
  ic.setAttribute('name', useIcon);
  ic.classList.add('file-tile-img');
  if (rounded) ic.classList.add('rounded');
  wrap.appendChild(ic);
  a.appendChild(wrap);
  a.appendChild(el('span', { class: 'file-tile-label', text: label }));
  if (year) a.appendChild(el('span', { class: 'file-tile-year', text: year }));
  return a;
}

// Walk all loaded stylesheets and return every class name (without the
// leading dot) whose rule defines a `--icon` custom property. Cross-
// origin sheets throw on .cssRules access — skip those silently.
function collectPxIconClasses() {
  const out = new Set();
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    if (!rules) continue;
    walkRules(rules, out);
  }
  return [...out];
}

function walkRules(rules, out) {
  for (const r of rules) {
    if (r.cssRules) walkRules(r.cssRules, out);   // recurse into @media / @supports
    if (!r.selectorText || !r.style) continue;
    const sel = r.selectorText;
    if (!sel.includes('.px-')) continue;
    if (!r.style.getPropertyValue('--icon')) continue;
    // Selector may have multiple class names; grab the .px-X tokens only.
    for (const m of sel.matchAll(/\.(px-[a-z0-9-]+)/gi)) {
      // Skip the helper classes themselves — we only want concrete icon classes.
      const cls = m[1];
      if (cls === 'px-icon' || cls === 'px-mask' || cls === 'px-icon-lg') continue;
      out.add(cls);
    }
  }
}
