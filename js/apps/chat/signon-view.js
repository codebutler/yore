// Sign-On window. Screen name + Sign On button, status + progress bar
// while we run the multi-step connect, error banner on failure with a
// retry path.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { loadOrCreate as loadIdentity, setScreenName } from '../../identity.js';
import { signOn as netSignOn } from './net.js';

let win = null;
let onSignedOn = null;
let onActionsReady = null;
let elements = null;

function captureElements() {
  elements = {
    name:     win.querySelector('.cb-talk-signon-name'),
    status:   win.querySelector('.cb-talk-signon-status'),
    progress: win.querySelector('.cb-talk-signon-progress'),
    error:    win.querySelector('.cb-talk-signon-error'),
    go:       win.querySelector('.cb-talk-signon-go'),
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
  'trystero-load-failed': 'Could not connect — chat library failed to load.',
  'storage-unavailable':  'Could not connect — local storage unavailable (private browsing?).',
  'relays-unreachable':   'Could not connect to Talk. The chat network is unreachable.',
  'webrtc-blocked':       'WebRTC is blocked on your network. Chat requires UDP traffic, which appears to be blocked here.',
};

async function doSignOn() {
  const name = elements.name.value.trim();
  if (!name) {
    setError('Please enter a screen name.');
    return;
  }
  await setScreenName(name);

  setError('');
  setBusy(true);
  setStatus('Connecting to the chat network…');

  try {
    await netSignOn({ onActionsReady });
    setStatus('Signed on.');
    setBusy(false);
    if (onSignedOn) onSignedOn();
  } catch (e) {
    setBusy(false);
    setStatus('');
    setError(ERROR_MESSAGES[e.code] || 'Could not connect.');
  }
}

export async function mount() {
  if (win) return win;
  win = await mountApp({
    title: 'Sign On',
    minimized: true,
    noMaximize: true,
    noResize: true,
    body: () => loadTemplate('templates/chat.html', 'tpl-talk-signon'),
  });
  captureElements();
  const id = await loadIdentity();
  elements.name.value = id.screenName;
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
