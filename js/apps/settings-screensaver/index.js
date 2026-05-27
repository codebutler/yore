// Saver configuration window. Lists every entry from the registry whose
// kind is 'wallpaper' or 'saver', with a checkbox for inclusion in the
// idle pool, a timeout selector, and a Preview button.
//
// Config reads/writes flow through the orchestrator
// (`getConfig` / `setConfig` / `previewSaver`), which owns persistence
// to localStorage — this window is just a view onto orchestrator state.

import { mountWindow } from '../../app-mount.js';
import { importCss } from '../../css-import.js';
// This window's styles live in the shared cb-screensaver.css. The window is
// isolated, so adopt that sheet into its shadow root instead of relying on
// the global document copy (which can't reach across the boundary).
const styleSheet = importCss(import.meta.url, '../../../css/cb-screensaver.css');
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { APPS, eligibleSaverIds } from '../../app-registry.js';
import {
  getConfig,
  setConfig,
  previewSaver,
} from '../../screensaver-orchestrator.js';

const TIMEOUT_OPTIONS = [
  [15,   '15 seconds'],
  [30,   '30 seconds'],
  [60,   '1 minute'],
  [120,  '2 minutes'],
  [300,  '5 minutes'],
  [600,  '10 minutes'],
  [1800, '30 minutes'],
  [null, 'Never'],
];

export function create() {
  let win = null;
  let currentSelectedId = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains('minimized'));
  }

  async function show() {
    await mountWindow({
      app: 'settings-screensaver',
      title: 'Screen Saver',
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: (w) => { win = w; },
    });
    refresh();
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    win = null;
    currentSelectedId = null;
  }

  function buildBody() {
    const root = document.createElement('div');
    root.className = 'settings-screensaver-body';

    // Timeout row
    const timeoutRow = document.createElement('div');
    timeoutRow.className = 'row';
    const tLabel = document.createElement('span');
    tLabel.textContent = 'Idle timeout';
    const tSel = document.createElement('select');
    tSel.id = 'saver-timeout-sel';
    for (const [val, label] of TIMEOUT_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = val == null ? 'null' : String(val);
      opt.textContent = String(label);
      tSel.appendChild(opt);
    }
    tSel.addEventListener('change', () => {
      const raw = tSel.value;
      setConfig({ timeoutSec: raw === 'null' ? null : Number(raw) });
    });
    timeoutRow.appendChild(tLabel);
    timeoutRow.appendChild(tSel);
    root.appendChild(timeoutRow);

    // Pool list (populated by refresh())
    const pool = document.createElement('div');
    pool.className = 'pool';
    pool.id = 'saver-pool';
    root.appendChild(pool);

    // Empty-pool hint
    const emptyHint = document.createElement('div');
    emptyHint.className = 'empty-hint';
    emptyHint.id = 'saver-empty-hint';
    emptyHint.textContent = 'Enable at least one saver.';
    emptyHint.style.display = 'none';
    root.appendChild(emptyHint);

    // Preview button row
    const previewRow = document.createElement('div');
    previewRow.className = 'row';
    const previewBtn = document.createElement('button');
    previewBtn.id = 'saver-preview-btn';
    previewBtn.textContent = 'Preview';
    previewBtn.addEventListener('click', () => {
      if (!currentSelectedId) return;
      hide();
      previewSaver(currentSelectedId);
    });
    previewRow.appendChild(previewBtn);
    root.appendChild(previewRow);

    return root;
  }

  function refresh() {
    if (!win) return;
    // Body content lives in the window's shadow root (isolated window) —
    // query through $root, not the window element.
    const root = /** @type {any} */ (win.$root);
    const cfg = getConfig();

    const tSel = root.querySelector('#saver-timeout-sel');
    tSel.value = cfg.timeoutSec == null ? 'null' : String(cfg.timeoutSec);

    const pool = root.querySelector('#saver-pool');
    while (pool.firstChild) pool.removeChild(pool.firstChild);

    const ids = eligibleSaverIds();
    ids.sort((a, b) => APPS[a].label.localeCompare(APPS[b].label));
    let firstEnabled = null;
    for (const id of ids) {
      const label = document.createElement('label');
      label.className = 'saver-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = cfg.enabled[id] !== false;
      cb.addEventListener('change', () => {
        setConfig({ enabled: { [id]: cb.checked } });
        updateEmptyHint();
      });
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'saver-preview-sel';
      radio.value = id;
      radio.addEventListener('change', () => {
        if (radio.checked) currentSelectedId = id;
      });
      const text = document.createElement('span');
      text.textContent = APPS[id].label;
      label.appendChild(cb);
      label.appendChild(radio);
      label.appendChild(text);
      pool.appendChild(label);

      if (cb.checked && firstEnabled == null) firstEnabled = { id, radio };
    }
    if (firstEnabled) {
      firstEnabled.radio.checked = true;
      currentSelectedId = firstEnabled.id;
    } else {
      currentSelectedId = null;
    }
    updateEmptyHint();
  }

  function updateEmptyHint() {
    if (!win) return;
    const root = /** @type {any} */ (win.$root);
    const cfg = getConfig();
    const anyOn = Object.values(cfg.enabled).some(Boolean);
    root.querySelector('#saver-empty-hint').style.display = anyOn ? 'none' : '';
  }

  return { show, hide, isVisible, onQuit };
}
