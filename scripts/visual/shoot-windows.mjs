// Screenshot every window in the pc desktop — app windows AND the
// secondary / system windows and overlays — for visual-regression diffing.
//
//   bun shoot-windows.mjs --url http://localhost:8000 --out ./shots/after
//
// Phases:
//   1. Every windowed app (kind 'app'/'game') via the registry's openApp().
//   2. A SCENE CATALOG of secondary windows + system dialogs/menus/overlays
//      that only open on interaction (Mail compose, Calendar editor, Buddies
//      IM/Get-Info/Prefs/Invite/Away, Properties, Run, Quick Look, the file
//      picker, alert/confirm/prompt dialogs, a context menu, the Start menu,
//      the share-info dialog). These are driven with MOCK data (a dummy
//      64-hex pubkey, a real VFS entry from vfs.stat, throwaway menu items).
//
// Boot: the first-run "Log On" panel is skipped by calling the app's own
// identity.setScreenName() then reloading (the screen name persists in the
// cb-identity IndexedDB, so boot no longer prompts). Animations/transitions
// are frozen — including inside each window's shadow root — so shots are
// stable. See scripts/visual/README.md + CLAUDE.md ("Playwright") for notes.
//
// Output: <out>/<name>.png + manifest.json (what shot, what was skipped/failed).

import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const BASE = arg('url', 'http://localhost:8000').replace(/\/$/, '');
const OUT = arg('out', './shots/out');
const ONLY = arg('only', '');
// `doom` hangs loading WASM headless; `linux` boots the whole wasm guest
// (needs channel artifacts + minutes — its own harness, not a window shot).
// snake/arkanoid/chomp/invaders/mines/walls are wallpaper/visual registry
// entries with no window — their windowed counterparts are registered as
// `<id>-app` and shoot normally.
const SKIP = new Set((arg('skip', 'doom,linux,snake,arkanoid,chomp,invaders,mines,walls') || '').split(',').filter(Boolean));
const SCREEN_NAME = 'Screenshot Bot';
const MOCK_PUBKEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2'; // 64 hex
const FREEZE = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}::selection{background:transparent!important;color:inherit!important}`;

await mkdir(OUT, { recursive: true });
// Keep --disable-gpu, do NOT swap in the SwiftShader flags from CLAUDE.md
// (--use-angle=swiftshader --enable-unsafe-swiftshader): under software GL
// the wallpaper's frame cadence makes Playwright's element-screenshot
// "waiting for element to be stable" spin until timeout on EVERY window.
// Nothing this harness shoots needs WebGL (`linux`, the one WebGL app, is
// skipped — booting the wasm guest is its own harness).
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(10000);
const errors = {};
const shot = [];
// Unhandled page errors, attributed to whatever app/scene was active. These
// are what raise the desktop's BSOD overlay (hidden at shot time — see
// HIDE_CLUTTER) — surfaced here instead of silently poisoning captures.
const pageErrors = [];
let currentLabel = 'boot';
page.on('pageerror', (e) => pageErrors.push({ during: currentLabel, error: String(e?.message || e).split('\n')[0] }));

// ── Boot + skip the login ────────────────────────────────────────────
// `?user=<name>` skips the first-run Log On panel on app versions that
// support it (js/boot-session.js). For older revs (e.g. the "before" side
// of a regression diff, predating that param) we fall back to seeding the
// screen name via the identity module + reloading.
await page.addInitScript(() => { try { localStorage.setItem('cb.boot.mobileWarningDismissed', '1'); } catch {} });
const ready = () => page.waitForFunction(async () => { try { const r = await import('/js/app-registry.js'); return r.appsByKind('app').length > 0; } catch { return false; } }, null, { timeout: 20000 });
await page.goto(`${BASE}/?user=${encodeURIComponent(SCREEN_NAME)}`, { waitUntil: 'domcontentloaded' });
// If the first-run Log On panel shows (revs without ?user support, or any
// fresh context), dismiss it: the field is pre-filled with a random name;
// fill it if empty, then click Log On + wait for it to go away. If ?user=
// already handled it, the panel never appears and the wait just times out.
try {
  const logOn = page.locator('button.cb-dialog-btn.primary').filter({ hasText: /log on/i });
  await logOn.waitFor({ state: 'visible', timeout: 6000 });
  const input = page.locator('.boot-field-row input').first();
  if (await input.count() && !(await input.inputValue())) await input.fill(SCREEN_NAME);
  await logOn.click();
  await logOn.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
} catch { /* no login panel — ?user= handled it */ }
await ready();
await page.addStyleTag({ content: FREEZE }).catch(() => {});
// A late-loading display font (VT323) reflows text after the shot — wait for
// the full font set before capturing anything.
await page.evaluate(() => document.fonts.ready).catch(() => {});
await page.waitForTimeout(300);

// Freeze animations inside every window's shadow root (the document-level
// sheet above can't cross the boundary). Re-run before each shot.
async function freezeShadows() {
  await page.evaluate((css) => {
    for (const body of document.querySelectorAll('cb-body')) {
      const root = body.shadowRoot;
      if (!root || root.__frozen) continue;
      const s = new CSSStyleSheet(); s.replaceSync(css);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, s];
      root.__frozen = true;
    }
  }, FREEZE).catch(() => {});
}

// Screenshot one element handle. Before shooting, hide clutter that
// otherwise pollutes the diff: any lingering `.cb-tooltip` (a hover tip from
// an earlier scene can bleed onto the next shot) and the auto-opened Network
// dial-up modal. With `solo`, also hide every OTHER cb-window so an
// overlapping neighbour doesn't bleed into this element's box. We toggle
// `visibility` (not `display`) so layout — and the target's on-screen
// position — is preserved, then restore it after the shot.
// Hide clutter that bleeds into a shot. Idempotent (skips already-hidden) so
// it can run again right before the screenshot — the Network dial-up modal
// opens ASYNC when the harness has no network, often after the first pass.
// Solo only hides cb-windows; the dial-up DIM SHEET is a body floater, so it
// (and the modal body) must be named explicitly. Hidden via `visibility` to
// preserve layout; restored in unhideClutter().
const HIDE_CLUTTER = `(doSolo) => {
  window.__shootHidden = window.__shootHidden || [];
  const hide = (el) => { if (el.__shootHid) return; el.__shootHid = 1; window.__shootHidden.push([el, el.style.visibility]); el.style.visibility = 'hidden'; };
  // Light-DOM floaters solo can't reach: a stale hover tooltip, the Network
  // dial-up modal's full-width backdrop dim-sheet (the modal auto-opens when
  // the harness has no network), and the desktop's BSOD error overlay — a
  // fixed max-z div that an unhandled error (an app killed mid-boot, an
  // offline fetch) raises over EVERYTHING, turning every later capture into
  // a solid blue rectangle. The error itself is recorded via pageErrors.
  document.querySelectorAll('.cb-tooltip, .cb-dialog-sheet-dim, #bsod').forEach(hide);
  // The dial-up modal window itself — unless it's the shoot target (the
  // sys-network-dialup scene captures it deliberately).
  document.querySelectorAll(':is(cb-window,.tk-window)[app="network"]:not([data-shoot-target])').forEach(hide);
  if (doSolo) document.querySelectorAll(':is(cb-window,.tk-window):not([data-shoot-target])').forEach(hide);
}`;

// A shot that is (nearly) one flat color is almost certainly NOT the window it
// claims to be — the classic vacuous-diff trap: an unpainted/hidden target
// screenshots bare wallpaper on BOTH revs and the diff reads a meaningless
// "0 pixels changed" (.claude/rules/gui-apps.md "Screenshot-harness traps").
// Decode the PNG and flag near-uniform captures so a human eyeballs them.
const suspect = {};
async function blankCheck(name) {
  try {
    const png = PNG.sync.read(await readFile(`${OUT}/${name}.png`));
    const { width: w, height: h, data } = png;
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4096))); // ~4k samples
    const colors = new Set();
    let n = 0, sum = 0, sumSq = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        n++; sum += luma; sumSq += luma * luma;
      }
    }
    const stddev = Math.sqrt(Math.max(0, sumSq / n - (sum / n) ** 2));
    if (colors.size < 8 || stddev < 2) suspect[name] = `near-blank (${colors.size} colors, luma σ=${stddev.toFixed(1)}) — eyeball the PNG`;
  } catch { /* unreadable PNG → downstream diff will complain */ }
}

async function shootEl(handle, name, { solo = false } = {}) {
  if (!handle) { errors[name] = 'no element'; return; }
  await handle.evaluate((el) => el.setAttribute('data-shoot-target', '')).catch(() => {});
  try {
    await page.evaluate(`(${HIDE_CLUTTER})(${solo})`).catch(() => {});
    // Blur any focused field + collapse its selection (recursing into shadow
    // roots — document.activeElement only sees the host) so a native field
    // selection highlight, which FREEZE's caret rule can't hide, doesn't show.
    await page.evaluate(() => {
      const clearSel = (s) => { try { s && s.removeAllRanges(); } catch {} };
      const defocus = (root) => {
        const ae = root.activeElement;
        if (ae && ae !== document.body) {
          try { if (typeof ae.setSelectionRange === 'function' && ae.value != null) ae.setSelectionRange(0, 0); } catch {}
          if (ae.shadowRoot) defocus(ae.shadowRoot);
          try { ae.blur(); } catch {}
        }
      };
      defocus(document);
      // Each shadow root keeps its own selection in Chromium; clear the
      // document's and every shadow's so a stale range can't paint a band.
      const walk = (root) => { if (root.getSelection) clearSel(root.getSelection()); root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) walk(el.shadowRoot); }); };
      walk(document);
    }).catch(() => {});
    // Re-hide: the dial-up modal may have opened during the waits above.
    await page.evaluate(`(${HIDE_CLUTTER})(${solo})`).catch(() => {});
    await handle.scrollIntoViewIfNeeded().catch(() => {});
    // Shoot cb-windows in their ACTIVE (focused) state — the async dial-up
    // modal steals focus mid-run, which would leave a random subset of shots
    // in the dimmed inactive look (opacity .92, no titlebar stripes).
    await handle.evaluate(async (el) => {
      if (el.tagName === 'CB-WINDOW' && !el.classList.contains('active')) {
        const wm = await import('/js/window-manager/index.js');
        wm.bringToFront(el);
      }
    }).catch(() => {});
    // The target must actually PAINT before we shoot. cb-window rests at
    // opacity:0 until its .fade-in.visible class pair lands — never strip
    // .fade-in to dodge the animation (FREEZE neutralizes it); an unpainted
    // window screenshots as bare wallpaper (see blankCheck above). The 0.5
    // cutoff tolerates deliberate translucency (inactive dim is 0.92) while
    // still catching opacity-0 rest states and mid-fade captures.
    const painted = await handle.evaluate((el) => {
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      return { opacity: cs.opacity, display: cs.display, visibility: cs.visibility, w: Math.round(r.width), h: Math.round(r.height) };
    }).catch(() => null);
    if (!painted || painted.display === 'none' || painted.visibility === 'hidden'
      || Number(painted.opacity) < 0.5 || painted.w < 8 || painted.h < 8) {
      errors[name] = `target not painted (opacity=${painted?.opacity ?? '?'}, ${painted?.w ?? '?'}×${painted?.h ?? '?'}) — not shot`;
      return;
    }
    await handle.screenshot({ path: `${OUT}/${name}.png` });
    shot.push(name);
    await blankCheck(name);
  } finally {
    await page.evaluate(() => {
      (window.__shootHidden || []).forEach(([el, v]) => { el.style.visibility = v; delete el.__shootHid; });
      window.__shootHidden = null;
      document.querySelectorAll('[data-shoot-target]').forEach((el) => el.removeAttribute('data-shoot-target'));
    }).catch(() => {});
  }
}

// ── Phase 1: every windowed app ──────────────────────────────────────
const apps = await page.evaluate(async () => {
  const r = await import('/js/app-registry.js');
  const seen = new Set(); const out = [];
  for (const kind of ['app', 'game']) for (const a of r.appsByKind(kind)) { if (!seen.has(a.id)) { seen.add(a.id); out.push({ id: a.id }); } }
  return out;
});
const wanted = ONLY ? new Set(ONLY.split(',')) : null;

for (const { id } of apps) {
  if (wanted && !wanted.has(id)) continue;
  if (SKIP.has(id)) { errors[id] = 'skipped'; continue; }
  currentLabel = id;
  try {
    await page.evaluate(async (i) => { const r = await import('/js/app-registry.js'); await r.openApp(i); }, id);
    // 12s: a fresh worktree server means cold module/wasm fetches — tic80's
    // engine takes >7s to first window on an uncached serve.
    await page.waitForSelector(`:is(cb-window,.tk-window)[app="${id}"]:not(.minimized)`, { timeout: 12000 });
    await page.waitForTimeout(450); await freezeShadows(); await page.waitForTimeout(120);
    const handles = await page.$$(`:is(cb-window,.tk-window)[app="${id}"]:not(.minimized)`);
    if (!handles.length) errors[id] = 'no window';
    for (let i = 0; i < handles.length; i++) await shootEl(handles[i], i === 0 ? id : `${id}__${i + 1}`, { solo: true });
  } catch (e) { errors[id] = String(e?.message || e).split('\n')[0]; }
  finally {
    await page.evaluate(async (i) => { const r = await import('/js/app-registry.js'); try { r.killApp(i); } catch {} }, id).catch(() => {});
    await page.waitForTimeout(100);
  }
}

// ── Phase 2: secondary windows + system overlays (mock data) ─────────
// `win:true` → screenshot the newest cb-window (tag-and-diff). `shoot` →
// screenshot that floater selector. `open` runs in the page with mock args.
const SCENES = [
  { name: 'sys-properties', win: true, open: async () => { const v = await import('/js/vfs/index.js'); const p = await import('/js/properties-window.js'); await p.showProperties(await v.stat('/Home/Documents')); } },
  // Dialogs + the Run dialog are mountWindow windows now (cb-window.cb-dialog
  // / cb-window.cb-run-dialog), not native <dialog> body floaters.
  { name: 'sys-run', shoot: ':is(cb-window,.tk-window).cb-run-dialog', open: async () => { (await import('/js/run-dialog.js')).openRunDialog('https://example.com'); } },
  // The picker is customDialog content — shoot its host cb-window (the inner
  // .cb-file-picker wrap lives in the dialog's shadow; solo-hiding would hide
  // its host and the paint gate correctly rejects the shot).
  { name: 'sys-file-picker', shoot: ':is(cb-window,.tk-window).cb-file-picker-dialog', open: async () => { (await import('/js/file-picker.js')).pickPath({ title: 'Choose a file', startPath: '/Home' }); } },
  { name: 'sys-quick-look', shoot: '.cb-ql-backdrop', open: async () => { const v = await import('/js/vfs/index.js'); const q = await import('/js/quick-look.js'); await q.openQuickLook(await v.stat('/Home/Documents')); } },
  { name: 'sys-dialog-alert', shoot: ':is(cb-window,.tk-window).cb-dialog', open: async () => { (await import('/js/dialog.js')).alertDialog('Your changes have been saved.', { title: 'Saved' }); } },
  { name: 'sys-dialog-confirm', shoot: ':is(cb-window,.tk-window).cb-dialog', open: async () => { (await import('/js/dialog.js')).confirmDialog('Move this item to the Trash?', { title: 'Confirm' }); } },
  { name: 'sys-dialog-prompt', shoot: ':is(cb-window,.tk-window).cb-dialog', open: async () => { (await import('/js/dialog.js')).promptDialog('New name:', { title: 'Rename', defaultValue: 'untitled.txt' }); } },
  { name: 'sys-context-menu', shoot: '.cb-context-menu', open: async () => { (await import('/js/context-menu.js')).openContextMenu(420, 320, [{ label: 'Open' }, { label: 'Get Info' }, { separator: true }, { label: 'Move to Trash' }]); } },
  { name: 'sys-start-menu', shoot: 'cb-start-menu, .cb-start-menu', open: async () => { (document.querySelector('cb-start-button') || document.querySelector('.cb-start-button'))?.click(); } },
  // The Network dial-up modal. ensureOnline() opens it; with no network it
  // settles to 'error', so force the canonical 'offline' state (Connect
  // button, no progress/error/stats) for a stable shot. The modal is a
  // SINGLETON — an earlier scene/app may already have opened it, in which
  // case it carries the data-pre-scene tag; clear that so the scene
  // selector captures it (and un-minimize it) regardless.
  { name: 'sys-network-dialup', win: true, open: async () => {
    const n = await import('/js/network/index.js');
    n.ensureOnline().catch(() => {});
    await new Promise((r) => setTimeout(r, 350));
    const w = /** @type {any} */ (document.querySelector(':is(cb-window,.tk-window)[app="network"]'));
    if (w) { w.removeAttribute('data-pre-scene'); w.classList.remove('minimized'); }
    const root = w && w.$root;
    if (root) {
      const q = (s) => root.querySelector(s);
      q('.cb-network-status').textContent = 'Not connected.';
      for (const s of ['.cb-network-progress', '.cb-network-error', '.cb-network-stats', '.cb-network-cancel', '.cb-network-retry', '.cb-network-disconnect']) { const el = q(s); if (el) el.hidden = true; }
      q('.cb-network-connect').hidden = false;
    }
  } },
  { name: 'mail-compose', win: true, open: async () => { const r = await import('/js/app-registry.js'); await r.openApp('mail'); const c = await import('/js/apps/mail/compose.js'); await c.openCompose({ to: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2', toName: 'Ada Lovelace', subject: 'Lunch Thursday?', body: 'Are you free around noon?' }); } },
  { name: 'calendar-editor', win: true, open: async () => { const r = await import('/js/app-registry.js'); await r.openApp('calendar'); const e = await import('/js/apps/calendar/editor.js'); await e.open({}); } },
  // The IM app is `buzz` (formerly buddies — same view modules). There is
  // deliberately NO buzz-im scene: an IM window needs a signed-on lobby
  // session (real network — the sign-on ceremony joins Trystero rooms), so
  // offline the flow only ever shows Sign On, which phase 1's `buzz` shot
  // already captures. Exercise IM windows on a preview deploy instead.
  { name: 'buzz-getinfo', win: true, open: async () => { const g = await import('/js/apps/buzz/getinfo-view.js'); await g.open('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2'); } },
  { name: 'buzz-prefs', win: true, open: async () => { const p = await import('/js/apps/buzz/prefs-view.js'); await (p.open || p.show)?.(); } },
  { name: 'buzz-away', win: true, open: async () => { await (await import('/js/apps/buzz/away-view.js')).open(); } },
  { name: 'buzz-invite', win: true, open: async () => { const i = await import('/js/apps/buzz/invite-view.js'); await i.showInvite({ fromName: 'Ada Lovelace', fromPubkey: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2', roomSlug: 'analytical-engine', password: null }); } },
  { name: 'share-info', win: true, open: async () => { const s = await import('/js/collab/share-dialogs.js'); s.makeShareInfo({ app: 'text', role: 'host', link: 'cb://join?s=demo&k=demo', parentWin: null, onStop: () => {} }).open(); } },
];

for (const sc of SCENES) {
  if (wanted && !wanted.has(sc.name)) continue;
  currentLabel = sc.name;
  try {
    await page.evaluate(() => document.querySelectorAll(':is(cb-window,.tk-window)').forEach((w) => w.setAttribute('data-pre-scene', '')));
    await page.evaluate(sc.open);
    const sel = sc.win ? ':is(cb-window,.tk-window):not([data-pre-scene]):not(.minimized)' : sc.shoot;
    await page.waitForSelector(sel, { timeout: 6000 });
    await page.waitForTimeout(450); await freezeShadows(); await page.waitForTimeout(120);
    const handle = await page.$(sel);
    await shootEl(handle, sc.name, { solo: true });
  } catch (e) { errors[sc.name] = String(e?.message || e).split('\n')[0]; }
  finally {
    // Close floaters/dialogs/menus + any windows opened by the scene.
    await page.keyboard.press('Escape').catch(() => {});
    await page.evaluate(() => {
      document.querySelectorAll('dialog.cb-dialog').forEach((d) => d.remove());
      document.querySelectorAll('.cb-context-menu,.cb-file-picker,.cb-ql-backdrop,cb-start-menu,.cb-start-menu,.cb-modal-host,.cb-dialog-sheet-dim').forEach((e) => e.remove());
      document.querySelectorAll(':is(cb-window,.tk-window):not([data-pre-scene])').forEach((w) => w.remove());
      document.querySelectorAll(':is(cb-window,.tk-window)[data-pre-scene]').forEach((w) => w.removeAttribute('data-pre-scene'));
    }).catch(() => {});
    await page.waitForTimeout(100);
  }
}

await writeFile(`${OUT}/manifest.json`, JSON.stringify({ base: BASE, count: shot.length, shot, suspect, errors, pageErrors }, null, 2));
await browser.close();
const errCount = Object.keys(errors).length;
console.log(`shot ${shot.length} window(s) → ${OUT}` + (errCount ? `  (${errCount} skipped/failed — see manifest.json)` : ''));
for (const [name, why] of Object.entries(suspect)) console.warn(`  SUSPECT ${name}: ${why}`);
for (const pe of pageErrors) console.warn(`  PAGE ERROR during ${pe.during}: ${pe.error}`);
