# Invite-link sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace slug-based room names with cryptographic invite links expressed as PC internal URLs (`paint:join?s=…&k=…`), bootable from a web `#link=` wrapper, with clipboard wrap/unwrap magic.

**Architecture:** Four layers — (L1) the existing `url-schemes` dispatcher routes `app:join?…` to an app's `openUrl`; (L2) Text/Paint mint/consume those URLs and derive a Trystero room + password + verified-host from the secret/pubkey in them; (L3) a `#link=<encoded internal URL>` web wrapper boots PC then routes the inner URL; (L0) a clipboard helper wraps internal→web on copy and unwraps web→internal on paste, with routers tolerant of both forms. Builds on the already-shipped owner/peer model, `cb-share-status`, and the Connecting… window.

**Tech Stack:** Vanilla ES modules (no build step). WebCrypto (Ed25519 sign/verify, SHA-256, getRandomValues — already used by `js/identity.js`; **confirmed working headless in `bun test`**, bun 1.3.14). Trystero (`password` config encrypts signaling; `joinRoom` proxied in `js/network/index.js`). Yjs via `js/collab/y-session.js`.

**Verification note:** Two verification paths. (1) The pure crypto/URL logic in `js/collab/invite.js` is unit-tested with **`bun test`** (co-located `js/collab/invite.test.js`) — Task 3 is real TDD. `invite.js` is kept dependency-light so it imports cleanly headless (no `identity.js`/IDB pull-in). (2) Everything DOM/network/app-wiring is verified with **typecheck + Playwright**: each such task ends with `bunx tsc -p jsconfig.json` (expect 0 errors) and, where observable, a `browser_evaluate` snippet against a running dev server (ask the user for the URL/port; do not start a server). Two-peer P2P behavior (host-verify ✓, cross-peer sync) cannot be exercised in a single offline browser — those steps are marked **manual/host-env** and call out exactly what to look for.

**Commit trailer:** end every commit message with
`Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>`

---

## File structure

- `js/url-schemes.js` (modify) — generic internal/external URL plumbing: add `isInternalUrl`, `toExternalLink`, `fromExternalLink`, `consumeLinkOnBoot`; teach `dispatchUrl` to unwrap an external `#link=` before routing.
- `js/clipboard.js` (**new**) — `copyText(text)` + `initClipboard()` installing document-level `copy`/`paste` magic. Pure wrap/unwrap; no sharing knowledge.
- `js/collab/invite.js` (**new**) — invite crypto + URL minting: `randomSecret`, `roomIdForSecret`, `buildJoinUrl`, `parseJoinParams`, `signRoomNonce`, `verifyRoomNonce`, base64url helpers.
- `js/main.js` (modify) — `initClipboard()` + `consumeLinkOnBoot()` in the boot sequence.
- `js/collab/y-session.js` (modify) — accept `{ roomId, password, expectHostPubkey }` (new) alongside `{ slug }` (back-compat shim); host-verify challenge/response; shim removed in the final task.
- `js/components/cb-share-status.js` (modify) — optional `hostName` → "hosted by <name> ✓".
- `js/collab/share-dialogs.js` (modify) — add `showInviteDialog(internalUrl)`; remove the slug prompts in the final task.
- `js/apps/text/index.js` + `js/apps/text/share.js` (modify) — `openUrl` join, Share-menu mint, remove Join menu, drop slug.
- `js/apps/paint/index.js` + `js/apps/paint/share.js` (modify) — same.

---

## Task 1: External-link plumbing in `url-schemes.js`

**Files:**
- Modify: `js/url-schemes.js`

- [ ] **Step 1: Add the internal/external helpers**

Append to `js/url-schemes.js` (after `dispatchUrl`):

```js
// True when `raw` begins with a scheme this registry can route.
export function isInternalUrl(raw) {
  const parsed = parseSchemeUrl(raw);
  return !!parsed && hasScheme(parsed.scheme);
}

// Wrap an internal URL into a portable web link that boots this
// deployment and then routes the inner URL. Fragment-encoded so the
// payload never reaches the static server or the relays.
export function toExternalLink(internalUrl) {
  const base = location.origin + location.pathname;
  return `${base}#link=${encodeURIComponent(internalUrl)}`;
}

// Inverse of toExternalLink. Returns the inner internal URL, or null if
// `raw` isn't one of our wrappers or the payload isn't a routable
// internal URL (so unrelated #fragments are never mangled).
export function fromExternalLink(raw) {
  if (typeof raw !== 'string') return null;
  const hash = raw.indexOf('#link=');
  if (hash === -1) return null;
  let inner;
  try { inner = decodeURIComponent(raw.slice(hash + '#link='.length)); }
  catch { return null; }
  return isInternalUrl(inner) ? inner : null;
}
```

- [ ] **Step 2: Teach `dispatchUrl` to unwrap external links first**

In `js/url-schemes.js`, at the very top of `dispatchUrl` (before `parseSchemeUrl`):

```js
export async function dispatchUrl(raw) {
  const unwrapped = fromExternalLink(raw);
  if (unwrapped) raw = unwrapped;          // accept the web-link form too
  const parsed = parseSchemeUrl(raw);
  // …existing body unchanged…
```

`fromExternalLink`/`isInternalUrl` are declared below `dispatchUrl`; function declarations hoist, so the forward reference is fine.

- [ ] **Step 3: Add the boot bridge**

Append to `js/url-schemes.js`:

```js
// Boot hook: if the page was opened via an invite web link
// (…#link=<internal URL>), route the inner URL and strip the fragment
// so the secret doesn't linger in the address bar or survive a reload.
export function consumeLinkOnBoot() {
  const inner = fromExternalLink(location.href);
  if (!inner) return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  dispatchUrl(inner);
}
```

- [ ] **Step 4: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 5: Verify round-trip + dispatch (browser_evaluate)**

Against the running app, evaluate:

```js
async () => {
  const m = await import('/js/url-schemes.js');
  const ext = m.toExternalLink('stickies:hello');
  return {
    ext,
    back: m.fromExternalLink(ext),                 // expect "stickies:hello"
    notOurs: m.fromExternalLink('https://x/#other=1'), // expect null
    isInternal: m.isInternalUrl('paint:join?s=1'), // expect true
    bogus: m.isInternalUrl('not a url'),            // expect false
  };
}
```
Expected: `back === "stickies:hello"`, `notOurs === null`, `isInternal === true`, `bogus === false`.

- [ ] **Step 6: Commit**

```bash
git add js/url-schemes.js
git commit -m "feat(url-schemes): internal/external link wrapping + boot bridge"
```

---

## Task 2: `clipboard.js` + boot wiring

**Files:**
- Create: `js/clipboard.js`
- Modify: `js/main.js`

- [ ] **Step 1: Create `js/clipboard.js`**

```js
// Central clipboard helper + the "magic" that keeps internal URLs
// portable. Copying an internal URL writes the external web link to the
// system clipboard; pasting an external web link drops the internal URL
// back in. We hook our own copy helper plus the PC tab's copy/paste
// events — not the OS clipboard globally — which is exactly the
// PC↔system boundary we want.

import { isInternalUrl, toExternalLink, fromExternalLink } from './url-schemes.js';

// Copy `text`, wrapping a bare internal URL into its portable web link.
export async function copyText(text) {
  const out = isInternalUrl(text) ? toExternalLink(text) : text;
  try { await navigator.clipboard.writeText(out); }
  catch (e) { console.warn('[clipboard] writeText failed:', e); }
}

export function initClipboard() {
  // Ctrl/Cmd-C over a selection that is exactly an internal URL → wrap.
  document.addEventListener('copy', (e) => {
    const sel = String(window.getSelection?.() ?? '').trim();
    if (!sel || !isInternalUrl(sel)) return;
    e.clipboardData?.setData('text/plain', toExternalLink(sel));
    e.preventDefault();
  });

  // Paste of an external web link → insert the unwrapped internal URL.
  document.addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text/plain') ?? '';
    const inner = fromExternalLink(pasted.trim());
    if (!inner) return;
    const el = e.target;
    const editable = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    if (!editable) return;
    e.preventDefault();
    if (el.isContentEditable) {
      document.execCommand('insertText', false, inner);
    } else {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, start) + inner + el.value.slice(end);
      const caret = start + inner.length;
      el.setSelectionRange(caret, caret);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}
```

- [ ] **Step 2: Wire into `js/main.js`**

Add imports near the other top imports:

```js
import { initClipboard } from './clipboard.js';
import { consumeLinkOnBoot } from './url-schemes.js';
```

At the end of `js/main.js`, after `initScreensaver();`:

```js
initClipboard();
// Registry + desktop are ready by here; route an invite web link if we
// were opened via one.
consumeLinkOnBoot();
```

- [ ] **Step 3: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 4: Verify copy wrap + paste unwrap (browser_evaluate)**

```js
async () => {
  const { copyText } = await import('/js/clipboard.js');
  await copyText('stickies:hello');
  let clip = null;
  try { clip = await navigator.clipboard.readText(); } catch {}
  // Paste-unwrap: synthesize a paste into a temp input.
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  const dt = new DataTransfer();
  dt.setData('text/plain', location.origin + location.pathname + '#link=' + encodeURIComponent('text:join?s=a&k=b'));
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  const val = input.value;
  input.remove();
  return { clip, val }; // clip ends with #link=stickies%3Ahello ; val === "text:join?s=a&k=b"
}
```
Expected: `clip` contains `#link=stickies%3Ahello`; `val === "text:join?s=a&k=b"`. (If `clip` is null because clipboard read needs a gesture, that's environmental — the `val` unwrap is the load-bearing check.)

- [ ] **Step 5: Commit**

```bash
git add js/clipboard.js js/main.js
git commit -m "feat(clipboard): wrap internal URLs on copy, unwrap on paste"
```

---

## Task 3: `collab/invite.js` — crypto + URL minting (TDD with `bun test`)

**Files:**
- Create: `js/collab/invite.test.js`
- Create: `js/collab/invite.js`

`invite.js` is a leaf module: WebCrypto + `URL`/`btoa`/`atob` globals only, **no `identity.js` import** (so it loads headless under `bun test`). It defines its own `hexToBytes`.

- [ ] **Step 1: Write the failing test**

Create `js/collab/invite.test.js`:

```js
import { test, expect } from 'bun:test';
import {
  randomSecret, roomIdForSecret, buildJoinUrl, parseJoinParams,
  signRoomNonce, verifyRoomNonce, randomNonce,
} from './invite.js';

const toHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

test('randomSecret is url-safe and 43 chars (32 bytes base64url)', () => {
  const s = randomSecret();
  expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(s.length).toBe(43);
  expect(randomSecret()).not.toBe(s);
});

test('roomIdForSecret is deterministic and secret-specific', async () => {
  const s = randomSecret();
  expect(await roomIdForSecret(s)).toBe(await roomIdForSecret(s));
  expect(await roomIdForSecret(s)).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(await roomIdForSecret(randomSecret())).not.toBe(await roomIdForSecret(s));
});

test('buildJoinUrl / parseJoinParams round-trip', () => {
  const url = buildJoinUrl({ scheme: 'paint', secret: 'sek_ABC-123', hostPubkey: 'deadbeef' });
  expect(url.startsWith('paint:join?')).toBe(true);
  expect(parseJoinParams(new URL(url))).toEqual({ secret: 'sek_ABC-123', hostPubkey: 'deadbeef' });
});

test('parseJoinParams rejects non-join path and missing params', () => {
  expect(parseJoinParams(new URL('paint:open?s=a&k=b'))).toBeNull();
  expect(parseJoinParams(new URL('paint:join?s=a'))).toBeNull();
  expect(parseJoinParams(new URL('paint:join?k=b'))).toBeNull();
});

test('signRoomNonce / verifyRoomNonce: valid verifies, tampering fails', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pubHex = toHex(await crypto.subtle.exportKey('raw', kp.publicKey));
  const roomId = await roomIdForSecret(randomSecret());
  const nonce = randomNonce();
  const sig = await signRoomNonce(kp.privateKey, roomId, nonce);
  expect(await verifyRoomNonce(pubHex, roomId, nonce, sig)).toBe(true);
  expect(await verifyRoomNonce(pubHex, roomId, randomNonce(), sig)).toBe(false); // tampered nonce
  const other = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const otherHex = toHex(await crypto.subtle.exportKey('raw', other.publicKey));
  expect(await verifyRoomNonce(otherHex, roomId, nonce, sig)).toBe(false); // wrong key
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `bun test js/collab/invite.test.js`
Expected: FAIL — `Cannot find module './invite.js'` (file not created yet).

- [ ] **Step 3: Implement `js/collab/invite.js`**

```js
// Invite crypto + internal-URL minting/parsing. Leaf module: WebCrypto +
// URL/btoa/atob globals only — no DOM, no transport, no identity/storage
// import, so it loads headless under `bun test`.
//
//   const secret = randomSecret();                       // host
//   const roomId = await roomIdForSecret(secret);
//   const url = buildJoinUrl({ scheme:'paint', secret, hostPubkey });
//   …peer side…
//   const p = parseJoinParams(new URL(url));             // { secret, hostPubkey }
//
// The secret is the capability (also the Trystero room password); the
// host pubkey anchors host verification (signRoomNonce / verifyRoomNonce).

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomSecret() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomNonce() {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

// Public, one-way room id. Relays see only this hash; the secret stays in the link.
export async function roomIdForSecret(secret) {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode('cb-room|' + secret));
  return b64url(new Uint8Array(hash));
}

// `scheme` is the app's registry id (e.g. 'text', 'paint').
export function buildJoinUrl({ scheme, secret, hostPubkey }) {
  const qs = new URLSearchParams({ s: secret, k: hostPubkey }).toString();
  return `${scheme}:join?${qs}`;
}

// `url` is the URL object url-schemes hands to openUrl(url, parsed).
export function parseJoinParams(url) {
  if (!url || url.pathname !== 'join') return null;
  const secret = url.searchParams.get('s');
  const hostPubkey = url.searchParams.get('k');
  if (!secret || !hostPubkey) return null;
  return { secret, hostPubkey };
}

// Host side: sign roomId||nonce with our Ed25519 private key (a CryptoKey).
export async function signRoomNonce(signingPrivateKey, roomId, nonce) {
  const sig = await crypto.subtle.sign('Ed25519', signingPrivateKey, enc.encode(roomId + '|' + nonce));
  return new Uint8Array(sig);
}

// Peer side: verify a host's signature against the pubkey (hex) from the link.
export async function verifyRoomNonce(hostPubkeyHex, roomId, nonce, sig) {
  try {
    const key = await crypto.subtle.importKey('raw', hexToBytes(hostPubkeyHex), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, sig, enc.encode(roomId + '|' + nonce));
  } catch (e) {
    console.warn('[invite] verifyRoomNonce failed:', e);
    return false;
  }
}
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `bun test js/collab/invite.test.js`
Expected: PASS — 5 tests pass. (`new URL('paint:join?s=a&k=b')` → `pathname:'join'`, `searchParams` populated is **confirmed** under bun 1.3.14 and is WHATWG-standard, so it holds in the browser too.)

- [ ] **Step 5: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors. (`*.test.js` is checked too; `bun:test` types resolve via bun's bundled types — if tsc complains about the `bun:test` import, add `// @ts-nocheck` to the test file's top, matching the project's tolerance for vendored/non-checked files.)

- [ ] **Step 6: Commit**

```bash
git add js/collab/invite.js js/collab/invite.test.js
git commit -m "feat(collab): invite crypto + internal-URL minting (bun test)"
```

---

## Task 4: Additive UI — `cb-share-status` host name + `showInviteDialog`

**Files:**
- Modify: `js/components/cb-share-status.js`
- Modify: `js/collab/share-dialogs.js`

- [ ] **Step 1: Add `hostName` to `cb-share-status`**

In `js/components/cb-share-status.js`, replace the `set(opts)` body to accept and render an optional verified host name:

```js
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
```

- [ ] **Step 2: Add `showInviteDialog` to `share-dialogs.js`**

In `js/collab/share-dialogs.js`, keep the existing exports for now and add:

```js
import { customDialog } from '../dialog.js';
import { copyText } from '../clipboard.js';

// Show the invite link with a Copy button. `internalUrl` is the canonical
// internal URL; Copy puts the portable web link on the system clipboard
// (copyText wraps it). Informational — closing does not stop hosting.
export async function showInviteDialog(internalUrl) {
  const body = document.createElement('div');
  body.className = 'cb-invite-dialog';
  const p = document.createElement('p');
  p.className = 'cb-invite-hint';
  p.textContent = 'Send this link to invite people. Anyone with it can join while you’re sharing.';
  const field = document.createElement('input');
  field.type = 'text';
  field.readOnly = true;
  field.className = 'cb-invite-link';
  field.value = internalUrl;
  body.append(p, field);
  await customDialog({
    title: 'Share',
    body,
    buttons: [
      { label: 'Copy link', value: 'copy' },
      { label: 'Done', value: 'done', default: true },
    ],
    onButton: (value) => {
      if (value === 'copy') { copyText(internalUrl); return false; } // keep open
      return true;
    },
  });
}
```

> NOTE: confirm `customDialog`'s option names against `js/dialog.js` before writing (it may expose `buttons`/`onButton` differently). If `customDialog` can't keep itself open on a button press, fall back to a `mountWindow` utility window like the old Paint share dialog — the Copy button calls `copyText(internalUrl)`, Done calls `closeWindow`. Either way: a read-only field showing `internalUrl` + a Copy button that calls `copyText`.

- [ ] **Step 3: Add dialog styling**

In `css/cb-share-status.css` (or a small block in `css/base.css` if dialog styles live there — match where `cb-prompt-body` is styled), add:

```css
.cb-invite-dialog { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; min-width: 320px; }
.cb-invite-hint { margin: 0; font-size: 14px; color: rgb(var(--c-fg) / 0.7); }
.cb-invite-link { font-family: 'VT323', monospace; background: var(--bg-input); color: rgb(var(--c-fg)); border: 1px solid rgb(var(--c-fg) / 0.3); padding: 4px 6px; }
```

- [ ] **Step 4: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 5: Verify (browser_evaluate)**

```js
async () => {
  await import('/js/components/cb-share-status.js');
  const el = document.createElement('cb-share-status');
  document.body.appendChild(el);
  el.set({ role: 'peer', state: 'connected', memberCount: 2, hostName: 'Alice' });
  const a = el.textContent;
  el.set({ role: 'peer', state: 'connected', memberCount: 2 });
  const b = el.textContent;
  el.remove();
  return { a, b }; // a === "hosted by Alice ✓ · 2 here", b === "Connected · 2 here"
}
```
Expected: `a === "hosted by Alice ✓ · 2 here"`, `b === "Connected · 2 here"`.

For `showInviteDialog`: **manual** — after Task 6 wires it, open Text → Share…, confirm the dialog shows the `text:join?…` URL and Copy puts a `…#link=text%3Ajoin…` URL on the clipboard.

- [ ] **Step 6: Commit**

```bash
git add js/components/cb-share-status.js js/collab/share-dialogs.js css/cb-share-status.css
git commit -m "feat(collab): host-name in cb-share-status + showInviteDialog"
```

---

## Task 5: `y-session` — new addressing + host verification (back-compat shim)

**Files:**
- Modify: `js/collab/y-session.js`

Keep the existing `slug` path working (Text/Paint still use it after this task) and add the new `{ roomId, password, expectHostPubkey }` path plus host-verify. The slug shim is removed in Task 8.

- [ ] **Step 1: Accept roomId/password and keep slug as a fallback**

In `joinSession`, replace the room-name resolution + joinRoom call:

```js
  const role = opts.role === 'peer' ? 'peer' : 'host';
  const { slug, appId, ydoc, awareness, hooks = {} } = opts;
  const expectHostPubkey = opts.expectHostPubkey || null;
  if (!appId || !ydoc || !awareness) throw new Error('y-session: appId, ydoc, awareness are required');
  // New path: caller supplies roomId (+ password). Old path: derive from slug.
  const roomId = opts.roomId || (slug ? roomNameFor(appId, slug) : null);
  if (!roomId) throw new Error('y-session: roomId or slug is required');
  const password = opts.password || undefined;

  await loadIdentity();
  await ensureOnline();
  const trystero = getTrystero();
  const room = trystero.joinRoom({ appId, password }, roomId);
```

(`password: undefined` on the slug path leaves signaling unencrypted, exactly as today.)

- [ ] **Step 2: Add the host-verify challenge/response actions**

After the presence block in `joinSession`, add:

```js
  // ── Host verification (peer challenges, host signs) ───────────────────
  // Only engaged when a peer was given the host's expected pubkey via the
  // invite link. Defeats a fellow secret-holder spoofing the host: the
  // signature is over a fresh nonce, so it can't be replayed.
  const [sendChal, recvChal] = room.makeAction('hv-chal');   // peer → host: { nonce }
  const [sendResp, recvResp] = room.makeAction('hv-resp');   // host → peer: sig bytes (top-level)
  const challenges = new Map(); // peerId → nonce we sent them
  let verifiedHostName = '';

  if (role === 'host') {
    recvChal(async (msg, peerId) => {
      if (stopped || !msg || typeof msg.nonce !== 'string') return;
      const id = currentIdentity();
      if (!id) return;
      try {
        const sig = await signRoomNonce(id.signingPrivateKey, roomId, msg.nonce);
        sendResp(sig, peerId);
      } catch (e) { console.warn('[y-session] sign challenge failed:', e); }
    });
  }

  if (role === 'peer' && expectHostPubkey) {
    recvResp(async (sig, peerId) => {
      if (stopped || !(sig instanceof Uint8Array)) return;
      const nonce = challenges.get(peerId);
      const m = members.get(peerId);
      if (!nonce || !m || m.role !== 'host') return;
      if (m.pubkey !== expectHostPubkey) return;
      const ok = await verifyRoomNonce(expectHostPubkey, roomId, nonce, sig);
      if (ok) { verifiedHostName = m.screenName || ''; recomputeAndFire(); }
    });
  }

  // Challenge any host we learn about (called from presence recv below).
  function maybeChallengeHost(peerId, m) {
    if (role !== 'peer' || !expectHostPubkey) return;
    if (!m || m.role !== 'host' || challenges.has(peerId)) return;
    const nonce = randomNonce();
    challenges.set(peerId, nonce);
    try { sendChal({ nonce }, peerId); } catch {}
  }
```

Add the imports at the top of the file:

```js
import { signRoomNonce, verifyRoomNonce, randomNonce } from './invite.js';
```

- [ ] **Step 3: Fire challenges on presence; surface verified host name**

In the presence `recv` handler, after `members.set(peerId, {...}); recomputeAndFire();` add:

```js
      maybeChallengeHost(peerId, members.get(peerId));
```

In `fireStatus`, include the verified host name:

```js
  const fireStatus = () => {
    try { hooks.onStatusChange?.({ state: status, memberCount: memberCount(), role, hostName: verifiedHostName }); }
    catch (e) { console.error('[y-session] onStatusChange threw:', e); }
  };
```

(`verifiedHostName` is declared in Step 2; it's `''` until a host is verified. Move the `let verifiedHostName = ''` declaration up beside `let status` so `fireStatus` closes over it — adjust ordering so there's no TDZ.)

- [ ] **Step 4: Gate peer "connected" on a verified host when one is expected**

In `recomputeAndFire`, the peer branch becomes:

```js
  const recomputeAndFire = () => {
    if (role === 'peer') {
      const hostOk = expectHostPubkey ? (hostPresent() && !!verifiedHostName) : hostPresent();
      if (hostOk) status = 'connected';
      else if (status === 'connected') status = 'disconnected';
    }
    fireStatus();
  };
```

- [ ] **Step 5: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 6: Verify slug path still works (manual/host-env)**

The currently-shipped Text/Paint still call `joinSession({ slug, … })`. Launch Text, pick Share…, enter a name — confirm it still starts hosting (status shows "Sharing · 1 here") and no console errors. (P2P sync across peers is unchanged and not exercisable single-browser.)

- [ ] **Step 7: Commit**

```bash
git add js/collab/y-session.js
git commit -m "feat(collab): y-session roomId/password addressing + host verification"
```

---

## Task 6: Migrate Text to invite links

**Files:**
- Modify: `js/apps/text/share.js`
- Modify: `js/apps/text/index.js`

- [ ] **Step 1: Host side in `share.js` — generate secret, derive room, return the link**

In `js/apps/text/share.js`, change `startSharing` to mint its own secret and pass the new addressing to `beginSession`. Replace the slug-driven host start:

```js
import { randomSecret, roomIdForSecret, buildJoinUrl, parseJoinParams } from '../../collab/invite.js';
// …
export async function startSharing(entry, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();
  await loadIdentity();
  const id = currentIdentity();
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const initial = entry.area.value;
  if (initial) ydoc.transact(() => { yText.insert(0, initial); }, 'local-init');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);
  await beginSession(entry, { roomId, password: secret, role: 'host' }, ydoc, yText, awareness, hooks);
  const link = buildJoinUrl({ scheme: 'text', secret, hostPubkey: id?.signingPubkey });
  if (typeof hooks.onStart === 'function') { try { hooks.onStart(link); } catch {} }
  return link;
}
```

- [ ] **Step 2: Peer side in `share.js` — join from an invite descriptor**

```js
export async function startPeerSession(entry, descriptor, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();
  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);
  await beginSession(entry, {
    roomId: descriptor.roomId, password: descriptor.secret,
    role: 'peer', expectHostPubkey: descriptor.hostPubkey,
  }, ydoc, yText, awareness, hooks);
}
```

- [ ] **Step 3: Thread the new addressing through `beginSession`**

Change `beginSession`'s signature from `(entry, slug, ydoc, yText, awareness, role, hooks)` to `(entry, conn, ydoc, yText, awareness, hooks)` where `conn = { roomId, password, role, expectHostPubkey? }`. Inside, set `session = { ...conn fields..., role: conn.role, … }` and call:

```js
  session.transport = await joinSession({
    roomId: conn.roomId, appId: APP_ID, password: conn.password,
    role: conn.role, expectHostPubkey: conn.expectHostPubkey,
    ydoc, awareness,
    hooks: {
      onStatusChange: ({ state, memberCount, hostName }) => {
        if (!session) return;
        session.state = state; session.memberCount = memberCount;
        hooks.onStatus?.({ role: conn.role, state, memberCount, hostName });
      },
      onTeardown: () => { /* unchanged */ },
    },
  });
```

Remove `currentSlug()` (no slugs). Keep `isSharing`, `currentText`, `stopSharing`, `stopActiveSession`, the cursor overlay, `diffApply`, `adjustCaretAcrossDelta` unchanged.

- [ ] **Step 4: `index.js` — Share menu mints the link, drop the Join item**

In `js/apps/text/index.js`, `textDocumentCfg.extraMenuItems` becomes just the Share toggle:

```js
    extraMenuItems: (win) => [
      { type: 'separator' },
      { label: isSharing(win._instance) ? 'Stop Sharing' : 'Share…',
        action: () => onShareClick(win._instance) },
    ],
```

Replace `onShareClick` and delete `onJoinClick`/`getLastSlug`/`setLastSlug`:

```js
  async function onShareClick(entry) {
    if (!entry) return;
    if (share.isSharing(entry)) { await share.stopSharing(entry); return; }
    const link = await share.startSharing(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) { const { showInviteDialog } = await import('../../collab/share-dialogs.js'); showInviteDialog(link); }
  }
```

Update `onShareStatus` to pass `hostName` through to the indicator:

```js
  function onShareStatus(entry, { role, state, memberCount, hostName }) {
    entry.shareStatus?.set({ role, state, memberCount, hostName });
    if (role !== 'peer') return;
    const editable = state === 'connected';
    if (entry.area) entry.area.readOnly = !editable;
    setBanner(entry,
      state === 'connected'  ? null :
      state === 'connecting' ? 'Connecting to host…' :
                               'Host disconnected — this session is read only.');
  }
```

- [ ] **Step 5: `index.js` — `openUrl` peer entry**

Add an `openUrl` to Text's `create()` return and implement it via the existing transient peer window. Replace the old `mountPeerWindow(slug)` call sites with a descriptor:

```js
  async function openUrl(url, _parsed) {
    const u = url instanceof URL ? url : null;
    const { parseJoinParams, roomIdForSecret } = await import('../../collab/invite.js');
    const params = u && parseJoinParams(u);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey, slug: '' });
  }
```

Change `mountPeerWindow(slug)` → `mountPeerWindow(descriptor)`; the Connecting… window title uses a short label (e.g. `descriptor.hostPubkey.slice(0,8)` or just "session"), and `wirePeerWindow` calls `share.startPeerSession(entry, descriptor, { onStatus, onStop })`. Add `openUrl` to the `return { show, hide, isVisible, openFile, openUrl, onQuit }`.

- [ ] **Step 6: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 7: Verify host mint + peer boot (browser_evaluate + manual)**

Host mint (manual): Text → Share… → dialog shows `text:join?s=…&k=…`; Copy puts the `#link=` web link on the clipboard; statusbar reads "Sharing · 1 here".

Peer boot (browser_evaluate, single-window — confirms routing + Connecting… window, not full P2P):
```js
async () => {
  const { dispatchUrl } = await import('/js/url-schemes.js');
  await dispatchUrl('text:join?s=' + 'AAAA'.repeat(11) + '&k=deadbeef');
  await new Promise(r => setTimeout(r, 300));
  return { connecting: !!document.querySelector('.cb-connecting'),
           peerHidden: getComputedStyle(document.querySelector('cb-window[name^="text-peer:"]')?.parentElement ? document.querySelector('cb-window[name^="text-peer:"]') : document.body).display };
}
```
Expected: a `.cb-connecting` window appears; the `text-peer:` window is hidden until connected. (It will not connect — no host — so after ~8s the Connecting… window shows the disconnected/failure state. That is correct.)

- [ ] **Step 8: Commit**

```bash
git add js/apps/text/index.js js/apps/text/share.js
git commit -m "feat(text): invite-link sharing via openUrl, drop slug + Join"
```

---

## Task 7: Migrate Paint to invite links

**Files:**
- Modify: `js/apps/paint/share.js`
- Modify: `js/apps/paint/index.js`

Mirror Task 6 for Paint. Paint's host already normalizes to a fresh 800×500 board, so host/peer wiring is identical apart from role + read-only gating (already in place).

- [ ] **Step 1: `share.js` — secret-based host/peer**

Change `startSharing(entry, slug, role, hooks)` to two entry points that take the new addressing. Host mints; peer takes a descriptor:

```js
import { randomSecret, roomIdForSecret, buildJoinUrl, parseJoinParams } from '../../collab/invite.js';

export async function startHost(entry, hooks) {
  await loadIdentity();
  const id = currentIdentity();
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  await beginSession(entry, { roomId, password: secret, role: 'host' }, hooks);
  return buildJoinUrl({ scheme: 'paint', secret, hostPubkey: id?.signingPubkey });
}

export async function startPeer(entry, descriptor, hooks) {
  await beginSession(entry, {
    roomId: descriptor.roomId, password: descriptor.secret,
    role: 'peer', expectHostPubkey: descriptor.hostPubkey,
  }, hooks);
}
```

Refactor the existing body of `startSharing` into `beginSession(entry, conn, hooks)` (builds Y.Doc/Y.Array/awareness/observer, calls `joinSession({ roomId: conn.roomId, appId: APP_ID, password: conn.password, role: conn.role, expectHostPubkey: conn.expectHostPubkey, ydoc, awareness, hooks })`). Map `onStatusChange` → `entry.share?.hooks.onStatus?.({ role: conn.role, state, memberCount, hostName })`. Keep `broadcastStroke`, cursor loop, `stopSharing`, `leaveBoard` unchanged. Remove `currentSlug`.

- [ ] **Step 2: `index.js` — Share mints, drop Join, openUrl peer entry**

`paintDocumentCfg.extraMenuItems` keeps only the Share toggle (delete the "Join shared canvas…" item). `onShareClick` becomes:

```js
  async function onShareClick(entry) {
    if (!entry) return;
    if (entry.share) { const mod = await shareModule(); await mod.stopSharing(entry); return; }
    const link = await beginSharingHost(entry, shareModule);
    if (link) { const { showInviteDialog } = await import('../../collab/share-dialogs.js'); showInviteDialog(link); }
  }
```

`beginSharing(entry, slug, role, shareModuleFn, onStatusGate)` splits into `beginSharingHost(entry, shareModuleFn)` (canvas prep + `mod.startHost(entry, { onStart, onStatus, onStop })`, returns the link) and `beginSharingPeer(entry, descriptor, shareModuleFn, gate)` (canvas prep + `mod.startPeer(entry, descriptor, { onStart, onStatus, onStop })`). The `onStatus` hook passes `hostName` to `onShareStatus` (add `hostName` to that function, peer side: `entry.shareStatus?.set({ role, state, memberCount, hostName })`).

Add `openUrl`:

```js
  async function openUrl(url) {
    const { parseJoinParams, roomIdForSecret } = await import('../../collab/invite.js');
    const params = url instanceof URL ? parseJoinParams(url) : null;
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }
```

Change `mountPeerWindow(slug)` → `mountPeerWindow(descriptor)`: its `beginSharing` call becomes `beginSharingPeer(entry, descriptor, shareModule, gate)`. Add `openUrl` to the `create()` return.

- [ ] **Step 3: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 4: Verify (browser_evaluate + manual)**

Same shape as Task 6 Step 7, with `paint:join?…` and `cb-window[name^="paint-peer:"]`. Manual: Paint → Share… → dialog shows `paint:join?…`; statusbar "Sharing · 1 here"; toolbar still has no Share button; document menu shows Share…/Stop Sharing and **no** Join item.

- [ ] **Step 5: Commit**

```bash
git add js/apps/paint/index.js js/apps/paint/share.js
git commit -m "feat(paint): invite-link sharing via openUrl, drop slug + Join"
```

---

## Task 8: Remove the slug shim and dead code

**Files:**
- Modify: `js/collab/y-session.js`
- Modify: `js/collab/share-dialogs.js`

- [ ] **Step 1: Drop the slug path from `y-session`**

Remove `ROOM_PREFIX_BY_APP`, `roomNameFor`, and the `slug` fallback. `joinSession` now requires `roomId`:

```js
  const roomId = opts.roomId;
  if (!roomId) throw new Error('y-session: roomId is required');
```

- [ ] **Step 2: Remove the slug prompts from `share-dialogs.js`**

Delete `promptShareSlug`, `promptJoinSlug`, and `sanitizeSlug` (now unreferenced). Keep `showInviteDialog`. Verify no remaining importers:

Run: `grep -rn "promptShareSlug\|promptJoinSlug\|sanitizeSlug\|currentSlug\|roomNameFor\|ROOM_PREFIX" js`
Expected: no matches.

- [ ] **Step 3: Typecheck**

Run: `bunx tsc -p jsconfig.json`
Expected: 0 errors.

- [ ] **Step 4: Full visual sweep (manual/host-env)**

With a dev server: Text and Paint each — Share… shows the invite link + Copy; document menus have no Join item; pasting a copied web link into the Run dialog (or opening it as a fresh tab) boots → Connecting… → (with a real second peer) joins and shows "hosted by <name> ✓"; closing the host flips peers to read-only "Disconnected". Two-peer + verified-host steps require a second real peer and working relays (host-env).

- [ ] **Step 5: Commit**

```bash
git add js/collab/y-session.js js/collab/share-dialogs.js
git commit -m "refactor(collab): remove slug room-naming shim and dead prompts"
```

---

## Self-review notes (gaps to watch during execution)

- **`customDialog` API** (Task 4 Step 2) is the one unverified interface — confirm option names in `js/dialog.js` first; the fallback (mountWindow utility window) is specified.
- **`new URL("text:join?s=…")` parsing** — **confirmed** (`pathname:'join'`, `searchParams` populated) under bun 1.3.14 / WHATWG URL; `invite.test.js` pins it regardless.
- **`bun test` typecheck interaction** — `bunx tsc` may include `*.test.js` and complain about the `bun:test` import; add `// @ts-nocheck` to test files if so (matches the project's tolerance for non-checked vendored files).
- **Trystero `password` on the slug path** is `undefined` (unencrypted, unchanged). New path always sets it.
- **Network proxy** (`js/network/index.js`) spreads `config`, so `password` rides through next to `turnConfig` with no change.
