// Sign-On window. Screen name + Sign On button, status + progress bar
// while we run the multi-step connect, error banner on failure with a
// retry path.

import { mountWindow } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { loadOrCreate as loadIdentity, setScreenName } from '../../identity.js';
import { ensureOnline } from '../../network/index.js';
import { quitApp } from '../../app-registry.js';
import { joinLobby } from './net.js';
import { autogenScreenName } from '../../screen-names.js';
// Shared per-window stylesheet (one constructable sheet, dedup'd by URL),
// adopted into this window's shadow root via the manifest `styles`.
import { styleSheet } from './index.js';

let win = null;
// The window's shadow content root, captured in setup. Body queries go
// through it (win.querySelector only sees the light-DOM chrome now).
let root = null;
let onSignedOn = null;
let onActionsReady = null;
let mountPromise = null;
let elements = null;

function captureElements() {
  elements = {
    name:     root.querySelector('.cb-talk-signon-name'),
    status:   root.querySelector('.cb-talk-signon-status'),
    progress: root.querySelector('.cb-talk-signon-progress'),
    error:    root.querySelector('.cb-talk-signon-error'),
    go:       root.querySelector('.cb-talk-signon-go'),
  };
}

function setStatus(text) {
  if (!elements) return;
  elements.status.hidden = !text;
  elements.status.textContent = text || '';
}

function setError(text) {
  if (!elements) return;
  elements.error.hidden = !text;
  elements.error.textContent = text || '';
}

function setBusy(busy) {
  elements.go.disabled = busy;
  elements.go.textContent = busy ? 'Signing on…' : 'SIGN ON';
  elements.progress.hidden = !busy;
  elements.name.disabled = busy;
}

const ERROR_MESSAGES = {
  'network-unavailable': 'Network is offline — could not sign on.',
  'storage-unavailable': 'Could not sign on — local storage unavailable (private browsing?).',
  'relays-unreachable':  'Could not reach the Buzz lobby.',
  'cancelled':           'Sign-on cancelled.',
};

// Discrete sign-on phase beats so it feels like the old AIM ceremony —
// each line lingers a moment instead of all flashing past at once.
const SIGNON_PHASE_FLOOR_MS = {
  contacting: 800,
  authing:    900,
  buddyList:  700,
  done:       400,
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function withFloor(ms, work) {
  const [result] = await Promise.all([work, sleep(ms)]);
  return result;
}

async function doSignOn() {
  const name = elements.name.value.trim();
  if (!name) {
    setError('Please enter a screen name.');
    return;
  }
  await setScreenName(name);

  setError('');
  setBusy(true);
  setStatus('Signing on…');

  try {
    // The network service shows its own dial-up modal while connecting,
    // then resolves. After that the lobby-join itself is fast (no probe)
    // — the staged status messages + floor delays give the sign-on the
    // old AIM cadence instead of flashing past in 20ms.
    await ensureOnline();

    setStatus('Contacting BuzzNet…');
    await sleep(SIGNON_PHASE_FLOOR_MS.contacting);

    setStatus('Authenticating ' + name + '…');
    await withFloor(SIGNON_PHASE_FLOOR_MS.authing, joinLobby({ onActionsReady }));

    setStatus('Loading buddy list…');
    await sleep(SIGNON_PHASE_FLOOR_MS.buddyList);

    setStatus('Signed on.');
    await sleep(SIGNON_PHASE_FLOOR_MS.done);
    setBusy(false);
    if (onSignedOn) onSignedOn();
  } catch (e) {
    setBusy(false);
    setStatus('');
    setError(ERROR_MESSAGES[e.code] || 'Could not sign on.');
  }
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
export async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}
async function buildWindow() {
  win = await mountWindow({
    app: 'buddies',
    title: 'Sign On',
    minimized: true,
    noMaximize: true,
    noResize: true,
    center: true,
    isolated: true,
    styles: [styleSheet],
    // × on the sign-on screen = full quit. The user isn't connected yet,
    // so there's nothing to "hide to" — the only sensible non-sign-on
    // state at this point is "Buddies is closed".
    onClose: () => quitApp('buddies'),
    body: () => loadTemplate('js/apps/buddies/template.html', 'tpl-talk-signon'),
    setup: (_win, contentRoot) => { root = contentRoot; },
  });
  captureElements();
  const id = await loadIdentity();
  // Identity creates new records with screenName: null — fill a default
  // here (Buddies owns the autogen) so the user sees a name pre-filled
  // even on first sign-on. They can edit it before clicking Sign On.
  elements.name.value = id.screenName || autogenScreenName();
  elements.go.addEventListener('click', doSignOn);
  elements.name.addEventListener('keydown', e => { if (e.key === 'Enter') doSignOn(); });
  return win;
}

export async function show() {
  await mount();
  setError('');
  setStatus('');
  setBusy(false);
  showWindowGroup(win);
  setTimeout(() => elements?.name?.focus(), 80);
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function setOnSignedOn(fn) {
  onSignedOn = fn;
}

// Called by index.js once we know the lobby room. Runs the moment
// Trystero actions are registered — before the WebRTC probe and any
// stabilization window — so recv handlers don't miss the first wave
// of presence broadcasts.
export function setOnActionsReady(fn) {
  onActionsReady = fn;
}

export function isVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

// Exposed so the chat orchestrator can surface a forced-signoff reason
// ("Lost connection…") next to the Sign On button when the user returns.
export { setError };
