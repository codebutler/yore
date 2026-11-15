/** @import * as PlaywrightTypes from "playwright" */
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
// yore-identity IndexedDB, so boot no longer prompts). Animations/transitions
// are frozen — including inside each window's shadow root — so shots are
// stable. See scripts/visual/README.md + CLAUDE.md ("Playwright") for notes.
//
// Output: <out>/<name>.png + manifest.json (what shot, what was skipped/failed).

import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { PNG } from "pngjs";

/** @param {string} n @param {string} d */
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = arg("url", "http://localhost:8000").replace(/\/$/, "");
const OUT = arg("out", "./shots/out");
const ONLY = arg("only", "");
// Main's legacy window reveal lasts 500ms. Capture only after both the legacy
// and retained frames have reached their resting geometry.
const SETTLE_MS = Number(arg("settle", "600"));
const SHOOT_DESKTOP = arg("desktop", "0") === "1";
const VIEWPORT_WIDTH = Number(arg("width", "1280"));
const VIEWPORT_HEIGHT = Number(arg("height", "860"));
const COLOR_SCHEME = arg("color-scheme", "light");
if (!["light", "dark", "no-preference"].includes(COLOR_SCHEME))
  throw new Error("Invalid color scheme");
const ACCENT = arg("accent", "blue");
const TASKBAR_EDGE = arg("edge", "");
const MOBILE_MODE = arg("mobile", "");
// `doom` hangs loading WASM headless; `linux` boots the whole wasm guest
// (needs channel artifacts + minutes — its own harness, not a window shot).
// snake/arkanoid/chomp/invaders/mines/walls are wallpaper/visual registry
// entries with no window — their windowed counterparts are registered as
// `<id>-app` and shoot normally.
const SKIP = new Set(
  (arg("skip", "doom,linux,snake,arkanoid,chomp,invaders,mines,walls") || "")
    .split(",")
    .filter(Boolean),
);
const SCREEN_NAME = "Screenshot Bot";
// NB: a mock 64-hex pubkey can't live up here as a shared constant — the
// window openers below are stringified and evaluated in the PAGE, so they
// can't close over anything Node-side. Each one inlines its own literal.
const FREEZE = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}::selection{background:transparent!important;color:inherit!important}`;

await mkdir(OUT, { recursive: true });
// Keep --disable-gpu, do NOT swap in the SwiftShader flags from CLAUDE.md
// (--use-angle=swiftshader --enable-unsafe-swiftshader): under software GL
// the wallpaper's frame cadence makes Playwright's element-screenshot
// "waiting for element to be stable" spin until timeout on EVERY window.
// Nothing this harness shoots needs WebGL (`linux`, the one WebGL app, is
// skipped — booting the wasm guest is its own harness).
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage({
  viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
  deviceScaleFactor: 1,
  colorScheme:
    COLOR_SCHEME === "dark" ? "dark" : COLOR_SCHEME === "no-preference" ? "no-preference" : "light",
});
page.setDefaultTimeout(10000);
/** @type {Record<string,string>} */
const errors = {};
/** @type {string[]} */
const shot = [];
// Unhandled page errors, attributed to whatever app/scene was active. These
// are what raise the desktop's BSOD overlay (hidden at shot time — see
// HIDE_CLUTTER) — surfaced here instead of silently poisoning captures.
/** @type {{during:string,error:string}[]} */
const pageErrors = [];
let currentLabel = "boot";
page.on("pageerror", (e) =>
  pageErrors.push({ during: currentLabel, error: String(e.stack || e.message || e) }),
);

// ── Boot + skip the login ────────────────────────────────────────────
// `?user=<name>` skips the first-run Log On panel on app versions that
// support it (shell/boot-session.ts). For older revs (e.g. the "before" side
// of a regression diff, predating that param) we fall back to seeding the
// screen name via the identity module + reloading.
await page.addInitScript(
  ({ accent, edge }) => {
    // Keep fresh-context data stable across revisions. userFS records use
    // random UUID primary keys, and IndexedDB breaks ties in its parent index
    // by that key; without a monotonic UUID source, otherwise-identical Amp
    // playlists arrive in a different order. No-argument Date construction is
    // fixed so live clock readouts compare exactly even when one gallery takes
    // longer to render; Date.now() still advances so timeout code keeps working.
    const NativeDate = Date;
    const visualEpoch = new NativeDate(2003, 8, 1, 9, 0, 0, 0).getTime();
    const visualStarted = performance.now();
    class VisualDate extends NativeDate {
      /** @param {...unknown} args */
      // Returning the native object constructed with new.target initializes Date slots without an extra allocation.
      // oxlint-disable-next-line eslint/constructor-super
      constructor(...args) {
        const value = /** @type {unknown} */ (
          Reflect.construct(NativeDate, args.length ? args : [visualEpoch], new.target)
        );
        if (!(value instanceof NativeDate)) throw new Error("Native Date construction failed");
        return value;
      }
      static now() {
        return visualEpoch + performance.now() - visualStarted;
      }
    }
    Object.defineProperty(globalThis, "Date", { configurable: true, value: VisualDate });
    try {
      Object.defineProperty(crypto, "randomUUID", {
        configurable: true,
        value: () => {
          // addInitScript runs again after the deliberate identity reload.
          // Keep the sequence in sessionStorage so the second document cannot
          // reuse IndexedDB primary keys and overwrite freshly seeded records.
          const key = "yore.shoot.uuidSequence";
          const sequence = Number(sessionStorage.getItem(key) ?? "0") + 1;
          sessionStorage.setItem(key, String(sequence));
          return `00000000-0000-4000-8000-${sequence.toString(16).padStart(12, "0")}`;
        },
      });
    } catch {}
    try {
      localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
      localStorage.setItem("yore.accent", accent);
      if (edge) localStorage.setItem("yore.taskbar.edge", edge);
    } catch {}
  },
  { accent: ACCENT, edge: TASKBAR_EDGE },
);
const ready = () =>
  page.waitForFunction(
    async () => {
      try {
        const r = await import("/sdk/system/apps.ts");
        const taskbar = document.querySelector("#yore-taskbar, yore-taskbar");
        const clock = document.querySelector("#yore-clock, yore-clock");
        const showDesktop = document.querySelector("#yore-show-desktop, yore-show-desktop");
        const quickLaunch = document.querySelector("#yore-quick-launch, .yore-quick-launch");
        return (
          r.appsByKind("app").length > 0 &&
          !!taskbar &&
          !!clock &&
          !!showDesktop &&
          (quickLaunch?.querySelectorAll(".px-icon").length ?? 0) >= 4
        );
      } catch {
        return false;
      }
    },
    null,
    { timeout: 20000 },
  );
const mobileQuery = MOBILE_MODE ? `&mobile=${encodeURIComponent(MOBILE_MODE)}` : "";
await page.goto(
  `${BASE}/?user=${encodeURIComponent(SCREEN_NAME)}&welcome=0&saver=0${mobileQuery}`,
  {
    waitUntil: "domcontentloaded",
  },
);
// If the first-run Log On panel shows (revs without ?user support, or any
// fresh context), dismiss it: the field is pre-filled with a random name;
// fill it if empty, then click Log On + wait for it to go away. If ?user=
// already handled it, the panel never appears and the wait just times out.
try {
  const logOn = page.locator(".yore-dialog").getByRole("button", { name: /log on/i });
  await logOn.waitFor({ state: "visible", timeout: 6000 });
  const input = page.locator(".boot-field-row input").first();
  if ((await input.count()) && !(await input.inputValue())) await input.fill(SCREEN_NAME);
  await logOn.click();
  await logOn.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
} catch {
  /* no login panel — ?user= handled it */
}
await ready();

// Give both revisions the same persisted machine identity. A fresh browser
// context otherwise mints a new keypair + hostname on every run, which makes
// Mail addresses, YoreNet fields, Spin copy, and the Start-menu side label
// light up in the diff even when their UI is pixel-identical.
await page.evaluate(async (screenName) => {
  const [{ setIdentity }, { schnorr }, { bytesToHex }, netIdentity, spinStore, vfs] =
    await Promise.all([
      import("/sdk/system/identity/internal/identity-storage.ts"),
      import("/vendor/noble-secp/noble-secp.mjs"),
      import("/sdk/std/hex.ts"),
      import("/sdk/system/neighbors/identity.ts"),
      // (A baseline from before the Weave → Spin rename also predates the tree
      // reorganization, whose paths every import here now uses.)
      import("/apps/spin/store.ts"),
      import("/sdk/system/files.ts"),
    ]);
  const nostrPrivKey = new Uint8Array(32).fill(1);
  await setIdentity({
    nostrPrivKey,
    nostrPubkey: bytesToHex(schnorr.getPublicKey(nostrPrivKey)),
    screenName,
    profile: "",
    prefs: {
      soundsEnabled: true,
      sendReadReceipts: true,
      shareActivity: true,
      awayMessage: "I am away from my computer right now.",
    },
    createdTs: new Date(2003, 7, 16, 12, 0, 0, 0).getTime(),
  });
  await netIdentity.getIdentity();
  await netIdentity.setHostname("SCREENSHOT-PC");
  await spinStore.ensureSite();
  await vfs.write("/Home/Site/index.md", {
    type: "webpage",
    icon: "px-file-text",
    title: "Home",
    body: spinStore.starterIndex("SCREENSHOT-PC"),
  });
}, SCREEN_NAME);
await page.reload({ waitUntil: "domcontentloaded" });
await ready();
// Menu keyboard handlers register through a lazily imported broker. Warm it
// before interaction scenes so the same synthetic key cannot land during the
// import gap on one revision but after registration on the other.
await page.evaluate(() => import("/sdk/system/keyboard.ts"));
if (TASKBAR_EDGE) {
  await page.evaluate(async (edge) => {
    const taskbar = await import("/shell/taskbar/edge.ts");
    taskbar.applyEdge(edge, { persist: false });
  }, TASKBAR_EDGE);
}
await page.waitForFunction(() => {
  /** @param {string} selector */
  const visible = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > 0 &&
      rect.bottom > 0 &&
      rect.left < innerWidth &&
      rect.top < innerHeight
    );
  };
  return (
    document.querySelectorAll("#yore-quick-launch .px-icon, .yore-quick-launch .px-icon").length >=
      4 &&
    visible("#yore-clock, yore-clock") &&
    (document.documentElement.classList.contains("mobile") ||
      visible("#yore-show-desktop, yore-show-desktop"))
  );
});
await page.addStyleTag({ content: FREEZE }).catch(() => {});
// A late-loading display font (VT323) reflows text after the shot — wait for
// the full font set before capturing anything.
await page.evaluate(() => document.fonts.ready).catch(() => {});
await page.waitForTimeout(300);

// Freeze animations inside every window's shadow root (the document-level
// sheet above can't cross the boundary). Re-run before each shot.
async function freezeShadows() {
  await page
    .evaluate((css) => {
      for (const body of document.querySelectorAll(".yore-window-body")) {
        const root = body.shadowRoot;
        if (!root || root.__frozen) continue;
        const s = new CSSStyleSheet();
        s.replaceSync(css);
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, s];
        root.__frozen = true;
      }
    }, FREEZE)
    .catch(() => {});
}

// Playwright's locator.hover() scrolls the target into view. That is useful
// for web pages, but wrong for a desktop regression harness: a retained
// wrapper can become a programmatic scroll container even when the visible
// control is already under the pointer, producing a branch-only 1px scroll
// that a real hover never causes. Move to the existing on-screen box instead
// and fail when the requested target is genuinely outside the viewport.
/** @param {string} selector */
async function hoverWithoutScroll(selector) {
  const target = page.locator(selector).first();
  await target.waitFor({ state: "visible" });
  const box = await target.boundingBox();
  if (!box) throw new Error(`hover target has no box: ${selector}`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (x < 0 || x > VIEWPORT_WIDTH || y < 0 || y > VIEWPORT_HEIGHT) {
    throw new Error(`hover target is outside the viewport: ${selector}`);
  }
  await page.mouse.move(x, y);
}

// Screenshot one element handle. Before shooting, hide clutter that
// otherwise pollutes the diff: any lingering `.yore-tooltip` (a hover tip from
// an earlier scene can bleed onto the next shot) and Network connect toasts /
// the Status window if open. With `solo`, also hide every OTHER yore-window so
// an overlapping neighbour doesn't bleed into this element's box. We toggle
// `visibility` (not `display`) so layout — and the target's on-screen
// position — is preserved, then restore it after the shot.
// Hide clutter that bleeds into a shot. Idempotent (skips already-hidden) so
// it can run again right before the screenshot. Solo only hides yore-windows;
// toast / dim-sheet floaters are body-mounted and must be named explicitly.
// Hidden via `visibility` to preserve layout; restored in unhideClutter().
const HIDE_CLUTTER = `(doSolo, hideStartMenu) => {
  window.__shootHidden = window.__shootHidden || [];
  const hide = (el) => { if (el.__shootHid) return; el.__shootHid = 1; window.__shootHidden.push([el, el.style.visibility]); el.style.visibility = 'hidden'; };
  // Light-DOM floaters solo can't reach: a stale hover tooltip, dialog
  // dim-sheets, Network connect toasts, and the desktop's BSOD error
  // overlay — a fixed max-z div that an unhandled error (an app killed
  // mid-boot, an offline fetch) raises over EVERYTHING, turning every
  // later capture into a solid blue rectangle. The error itself is
  // recorded via pageErrors.
  document.querySelectorAll('.yore-tooltip, .yore-dialog-sheet-dim, .yore-notify-stack, body > div[style*="right: 12px"][style*="bottom: 44px"], #bsod').forEach(hide);
  // Network Status window — unless it's the shoot target (sys-network-dialup).
  document.querySelectorAll('.yore-window[app="network"]:not([data-shoot-target])').forEach(hide);
  if (hideStartMenu) document.querySelectorAll('#yore-start-menu, yore-start-menu').forEach(hide);
  if (doSolo) document.querySelectorAll('.yore-window:not([data-shoot-target]):not([data-shoot-owner])').forEach(hide);
}`;

const UNHIDE_CLUTTER = `() => {
  (window.__shootHidden || []).forEach(([el, value]) => {
    el.style.visibility = value;
    delete el.__shootHid;
  });
  window.__shootHidden = null;
}`;

// A shot that is (nearly) one flat color is almost certainly NOT the window it
// claims to be — the classic vacuous-diff trap: an unpainted/hidden target
// screenshots bare wallpaper on BOTH revs and the diff reads a meaningless
// "0 pixels changed" (.claude/rules/gui-apps.md "Screenshot-harness traps").
// Decode the PNG and flag near-uniform captures so a human eyeballs them.
/** @type {Record<string,string>} */
const suspect = {};
/** @param {string} name */
async function blankCheck(name) {
  try {
    const png = PNG.sync.read(await readFile(`${String(OUT)}/${name}.png`));
    const { width: w, height: h, data } = png;
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4096))); // ~4k samples
    const colors = new Set();
    let n = 0,
      sum = 0,
      sumSq = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        n++;
        sum += luma;
        sumSq += luma * luma;
      }
    }
    const stddev = Math.sqrt(Math.max(0, sumSq / n - (sum / n) ** 2));
    if (colors.size < 8 || stddev < 2)
      suspect[name] =
        `near-blank (${String(colors.size)} colors, luma σ=${stddev.toFixed(1)}) — eyeball the PNG`;
  } catch {
    /* unreadable PNG → downstream diff will complain */
  }
}

/** @param {PlaywrightTypes.ElementHandle<Element>|null} handle @param {string} name @param {{solo?:boolean,preserveFocus?:boolean}} [options] */
async function shootEl(handle, name, { solo = false, preserveFocus = false } = {}) {
  if (!handle) {
    errors[name] = "no element";
    return;
  }
  await handle
    .evaluate((el) => {
      el.setAttribute("data-shoot-target", "");
    })
    .catch(() => {});
  await handle
    .evaluate((el) => {
      /** @type {Element|null} */
      let current = el;
      while (current) {
        if (current.matches(".yore-window")) {
          current.setAttribute("data-shoot-owner", "");
          break;
        }
        const root = current.getRootNode();
        current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
    })
    .catch(() => {});
  try {
    await page.evaluate(`(${HIDE_CLUTTER})(${String(solo)}, false)`).catch(() => {});
    // Blur any focused field + collapse its selection (recursing into shadow
    // roots — document.activeElement only sees the host) so a native field
    // selection highlight, which FREEZE's caret rule can't hide, doesn't show.
    if (!preserveFocus)
      await page
        .evaluate(() => {
          /** @param {Selection|null} s */
          const clearSel = (s) => {
            try {
              if (s) s.removeAllRanges();
            } catch {}
          };
          /** @param {Document|ShadowRoot} root */
          const defocus = (root) => {
            const ae = root.activeElement;
            if (ae && ae !== document.body) {
              try {
                if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement)
                  ae.setSelectionRange(0, 0);
              } catch {}
              if (ae.shadowRoot) defocus(ae.shadowRoot);
              try {
                if (ae instanceof HTMLElement) ae.blur();
              } catch {}
            }
          };
          defocus(document);
          // Each shadow root keeps its own selection in Chromium; clear the
          // document's and every shadow's so a stale range can't paint a band.
          /** @param {Document|ShadowRoot} root */
          const walk = (root) => {
            if ("getSelection" in root && typeof root.getSelection === "function") {
              const selection = /** @type {unknown} */ (root.getSelection());
              if (selection === null || selection instanceof Selection) clearSel(selection);
            }
            root.querySelectorAll("*").forEach((el) => {
              if (el.shadowRoot) walk(el.shadowRoot);
            });
          };
          walk(document);
        })
        .catch(() => {});
    // Re-hide: the dial-up modal may have opened during the waits above.
    await page.evaluate(`(${HIDE_CLUTTER})(${String(solo)}, false)`).catch(() => {});
    // Never scroll desktop chrome into view. Playwright implements this by
    // scrolling an ancestor even for fixed-position floaters; the resulting
    // scroll event re-anchors a narrow Start menu at the taskbar and collapses
    // it to zero height. Desktop targets are already placed in the viewport,
    // and the painted-box assertion below reports any target that is not.
    // Shoot yore-windows in their ACTIVE (focused) state — the async dial-up
    // modal steals focus mid-run, which would leave a random subset of shots
    // in the dimmed inactive look (opacity .92, no titlebar stripes).
    await handle
      .evaluate(async (el) => {
        if (el.tagName === "CB-WINDOW" && !el.classList.contains("active")) {
          const wm = await import("/sdk/system/windows/internal/index.ts");
          // Before-arm CB-WINDOW hosts use the retired DOM ABI, guarded by the tag above.
          Reflect.apply(wm.bringToFront, wm, [el]);
        }
      })
      .catch(() => {});
    if (name === "sys-taskbar-cold") {
      await page.waitForFunction(() => {
        const selectors = [
          "#yore-quick-launch, .yore-quick-launch",
          "#yore-clock, yore-clock",
          "#yore-show-desktop, yore-show-desktop",
        ];
        const rects = selectors.map((selector) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return [rect.left, rect.top, rect.width, rect.height];
        });
        const required = document.documentElement.classList.contains("mobile") ? [rects[1]] : rects;
        if (
          required.some(
            (rect) =>
              !rect ||
              rect[2] <= 0 ||
              rect[3] <= 0 ||
              rect[0] >= innerWidth ||
              rect[1] >= innerHeight,
          )
        ) {
          window.__taskbarStable = null;
          return false;
        }
        const signature = JSON.stringify(rects);
        const now = performance.now();
        if (!window.__taskbarStable || window.__taskbarStable.signature !== signature) {
          window.__taskbarStable = { signature, since: now };
          return false;
        }
        return now - window.__taskbarStable.since >= 500;
      });
    }
    // The target must actually PAINT before we shoot. yore-window rests at
    // opacity:0 until its .fade-in.visible class pair lands — never strip
    // .fade-in to dodge the animation (FREEZE neutralizes it); an unpainted
    // window screenshots as bare wallpaper (see blankCheck above). The 0.5
    // cutoff tolerates deliberate translucency (inactive dim is 0.92) while
    // still catching opacity-0 rest states and mid-fade captures.
    const painted = await handle
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          opacity: cs.opacity,
          display: cs.display,
          visibility: cs.visibility,
          position: cs.position,
          x: r.x,
          y: r.y,
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      })
      .catch(() => null);
    if (
      !painted ||
      painted.display === "none" ||
      painted.visibility === "hidden" ||
      Number(painted.opacity) < 0.5 ||
      painted.w < 8 ||
      painted.h < 8
    ) {
      errors[name] =
        `target not painted (opacity=${painted?.opacity ?? "?"}, ${String(painted?.w ?? "?")}×${String(painted?.h ?? "?")}) — not shot`;
      return;
    }
    if (name === "tic80") {
      // TIC-80 paints both its boot sequence and blinking text cursor into an
      // OffscreenCanvas, so CSS animation freezing cannot make this shot
      // deterministic. Move its software mouse cursor off the stage, then
      // sample frames until the console's block cursor is in its ON phase.
      // Requiring that block also proves the boot animation has completed.
      await page.mouse.move(1279, 859);
      const deadline = Date.now() + 5000;
      let frame = null;
      while (Date.now() < deadline) {
        frame = await handle.screenshot();
        const png = PNG.sync.read(frame);
        const x = Math.round((50 / 770) * png.width);
        const y = Math.round((187 / 453) * png.height);
        const offset = (y * png.width + x) * 4;
        const [red, green, blue] = png.data.subarray(offset, offset + 3);
        if (red > 80 && red > green * 1.4 && red > blue * 1.1) break;
        frame = null;
        await page.waitForTimeout(80);
      }
      if (!frame) throw new Error("TIC-80 did not reach its stable console cursor frame");
      await writeFile(`${String(OUT)}/${name}.png`, frame);
    } else if (name === "filer") {
      // VFS notifications can start another asynchronous FolderView render
      // between the ready check and the screenshot. That render deliberately
      // clears the old grid before rebuilding it, producing a transient empty
      // pane on both revisions. Select a frame with the four root-folder tiles
      // actually painted so main/current compare the settled UI.
      const deadline = Date.now() + 5000;
      let frame = null;
      while (Date.now() < deadline) {
        frame = await handle.screenshot();
        const png = PNG.sync.read(frame);
        let ink = 0;
        const left = Math.round((190 / 640) * png.width);
        const right = Math.round((530 / 640) * png.width);
        const top = Math.round((72 / 440) * png.height);
        const bottom = Math.round((132 / 440) * png.height);
        for (let y = top; y < bottom; y++) {
          for (let x = left; x < right; x++) {
            const offset = (y * png.width + x) * 4;
            const red = png.data[offset];
            const green = png.data[offset + 1];
            const blue = png.data[offset + 2];
            if (red < 130 && green < 150 && blue < 200) ink++;
          }
        }
        if (ink > 100) break;
        frame = null;
        await page.waitForTimeout(80);
      }
      if (!frame) throw new Error("Filer did not reach a painted root-folder tile frame");
      await writeFile(`${String(OUT)}/${name}.png`, frame);
    } else if (painted.position === "fixed") {
      // locator.screenshot() always performs its own scroll-into-view step,
      // even when a fixed floater is already fully visible. That scroll
      // repositions narrow menus through their scroll listener. Clip the
      // already-measured viewport box instead so capture is side-effect free.
      await page.screenshot({
        path: `${String(OUT)}/${name}.png`,
        clip: {
          x: painted.x,
          y: painted.y,
          width: painted.w,
          height: painted.h,
        },
      });
    } else {
      await handle.screenshot({ path: `${String(OUT)}/${name}.png` });
    }
    shot.push(name);
    await blankCheck(name);
  } finally {
    await page
      .evaluate(() => {
        document.querySelectorAll("[data-shoot-target]").forEach((el) => {
          el.removeAttribute("data-shoot-target");
        });
        document.querySelectorAll("[data-shoot-owner]").forEach((el) => {
          el.removeAttribute("data-shoot-owner");
        });
      })
      .catch(() => {});
    await page.evaluate(`(${UNHIDE_CLUTTER})()`).catch(() => {});
  }
}

/** @param {string} name */
async function shootDesktop(name) {
  if (!SHOOT_DESKTOP) return;
  if (name === "filer") {
    // The root FolderView can briefly clear itself while processing a VFS
    // notification after the element shot. Do not capture that intermediate
    // empty pane in the immediately-following whole-desktop frame.
    await page
      .waitForFunction(
        () => {
          const win = document.querySelector('.yore-window[app="filer"]');
          const root = win?.querySelector(".yore-window-body")?.shadowRoot;
          return (root?.querySelectorAll(".yore-folder-view-tile").length ?? 0) >= 4;
        },
        null,
        { timeout: 5000 },
      )
      .catch(() => {});
  }
  // Main's legacy tray and the retained tray register system/app entries from
  // concurrent boot paths. Normalize the same permanent boundaries used by
  // the product (volume first, network last) so a timing-only child order
  // cannot masquerade as an icon geometry regression.
  await page
    .evaluate(() => {
      const tray = document.querySelector("#yore-tray, yore-tray");
      if (!tray) return;
      /** @param {Element} element */
      const rank = (element) =>
        element.getAttribute("data-id") === "volume"
          ? -1
          : element.getAttribute("data-id") === "network"
            ? 1
            : 0;
      [...tray.children]
        .sort((left, right) => rank(left) - rank(right))
        .forEach((element) => tray.appendChild(element));
    })
    .catch(() => {});
  try {
    // Whole-desktop frames still need the same transient-floater isolation as
    // element shots. Keep the Start menu only for its two explicit scenes.
    const hideStartMenu = !name.startsWith("sys-start-menu");
    await page.evaluate(`(${HIDE_CLUTTER})(false, ${String(hideStartMenu)})`).catch(() => {});
    await page.screenshot({ path: `${String(OUT)}/${name}__desktop.png` });
    shot.push(`${name}__desktop`);
    await blankCheck(`${name}__desktop`);
  } finally {
    await page.evaluate(`(${UNHIDE_CLUTTER})()`).catch(() => {});
  }
}

// ── Phase 1: every windowed app ──────────────────────────────────────
const apps = await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  const seen = new Set();
  const out = [];
  for (const kind of ["app", "game"])
    for (const a of r.appsByKind(kind)) {
      if (!seen.has(a.id)) {
        seen.add(a.id);
        out.push({ id: a.id });
      }
    }
  return out;
});
const wanted = ONLY ? new Set(ONLY.split(",")) : null;

/** @param {string} id */
async function waitForStableAppContent(id) {
  if (id === "tic80") {
    // Let the worker get beyond its initial black frame. The exact stable
    // console frame is selected in shootEl(): startup speed differs between
    // worktrees, and the console cursor continues blinking after boot.
    await page.waitForTimeout(1500);
    return;
  }
  if (!["filer", "flash", "glyphs", "internals", "mail"].includes(id)) return;
  // These apps open their shell before async VFS/service/mail data has
  // populated. Screenshots of those intermediate empty tables/panes are not
  // baselines and create false main/current diffs.
  await page
    .waitForFunction(
      (appId) => {
        const win = document.querySelector(`.yore-window[app="${appId}"]`);
        const root = win?.querySelector(".yore-window-body")?.shadowRoot;
        if (!root) return false;
        if (appId === "filer") return Boolean(root.querySelector(".yore-folder-view-tile"));
        if (appId === "flash") {
          const images = [...root.querySelectorAll(".fl-tile-thumb img")];
          return images.length >= 12 && images.every((image) => image.complete);
        }
        if (appId === "glyphs") {
          // The grid mounts all tiles before its viewport hydrator attaches
          // resources. A fully built but mostly blank grid is not stable.
          return root.querySelectorAll('[style*="mask: url("]').length >= 50;
        }
        const rowCount = root.querySelectorAll("tbody tr").length;
        return appId === "internals" ? rowCount >= 3 : rowCount >= 1;
      },
      id,
      { timeout: 6000 },
    )
    .catch(() => {});
}

for (const { id } of apps) {
  if (wanted && !wanted.has(id)) continue;
  if (SKIP.has(id)) {
    errors[id] = "skipped";
    continue;
  }
  currentLabel = id;
  try {
    await page.evaluate(async (i) => {
      const r = await import("/sdk/system/apps.ts");
      await r.openApp(i);
    }, id);
    // 12s: a fresh worktree server means cold module/wasm fetches — tic80's
    // engine takes >7s to first window on an uncached serve.
    await page.waitForSelector(`.yore-window[app="${id}"]:not(.minimized)`, { timeout: 12000 });
    await waitForStableAppContent(id);
    await page.waitForTimeout(SETTLE_MS);
    await freezeShadows();
    await page.waitForTimeout(120);
    const handles = await page.$$(`.yore-window[app="${id}"]:not(.minimized)`);
    // Amp creates its cluster concurrently, so DOM insertion order depends on
    // which mount wins the race. Keep its semantic window order fixed before
    // assigning amp / amp__2 / amp__3 screenshot names.
    if (id === "amp") {
      const names = await Promise.all(
        handles.map((handle) => handle.evaluate((element) => element.getAttribute("name") || "")),
      );
      const byName = new Map(names.map((name, index) => [name, handles[index]]));
      handles.splice(
        0,
        handles.length,
        ...["Amp", "Playlist", "Viz", "Sequencer"].map((name) => byName.get(name)).filter(Boolean),
      );
    }
    if (!handles.length) errors[id] = "no window";
    for (let i = 0; i < handles.length; i++) {
      const name = i === 0 ? id : `${id}__${String(i + 1)}`;
      await shootEl(handles[i], name, { solo: true });
      await shootDesktop(name);
    }
  } catch (e) {
    errors[id] = String(e?.message || e).split("\n")[0];
  } finally {
    currentLabel = `${id}:kill`;
    await page
      .evaluate(async (i) => {
        const r = await import("/sdk/system/apps.ts");
        try {
          r.killApp(i);
        } catch {}
      }, id)
      .catch(() => {});
    await page.waitForTimeout(100);
    // Some app stores finish an async refresh after killApp() and re-register
    // their tray entry (Tasks is the common offender on main). Remove the
    // logical tray record as well as the process so the next app is captured
    // in an isolated state instead of inheriting the previous app's chrome.
    await page
      .evaluate(async (i) => {
        const [r, tray] = await Promise.all([
          import("/sdk/system/apps.ts"),
          import("/sdk/system/tray.ts"),
        ]);
        tray.remove(i);
        try {
          r.killApp(i);
        } catch {}
      }, id)
      .catch(() => {});
    await page.waitForTimeout(100);
  }
}

// ── Phase 2: secondary windows + system overlays (mock data) ─────────
// `win:true` → screenshot the newest yore-window (tag-and-diff). `shoot` →
// screenshot that floater selector. `open` runs in the page with mock args.
const openTaskbarWithCalc = async () => {
  void (await import("/sdk/system/apps.ts")).openApp("calc");
  await new Promise((resolve, reject) => {
    const started = performance.now();
    const poll = () => {
      if (
        document.querySelector(
          '#yore-tasks [id^="yore-task-button-"], #yore-task-switcher, yore-task-button',
        )
      ) {
        resolve(undefined);
        return;
      }
      if (performance.now() - started > 5000) {
        reject(new Error("taskbar button did not appear"));
        return;
      }
      requestAnimationFrame(poll);
    };
    poll();
  });
  const clock = document.querySelector("#yore-clock, yore-clock");
  if (clock instanceof HTMLElement) clock.style.visibility = "hidden";
};

const SCENES = [
  {
    name: "sys-executor-image",
    shoot: "#visual-executor-image",
    open: async () => {
      const registry = await import("/sdk/system/apps.ts");
      await registry.openApp("executor");
      let target;
      for (let attempt = 0; attempt < 100 && !target; attempt++) {
        for (const body of document.querySelectorAll(".yore-window-body")) {
          const root = body.shadowRoot;
          const label = [...(root?.querySelectorAll("div") ?? [])].find(
            (element) => element.children.length === 0 && element.textContent.trim() === "MacPaint",
          );
          let row = label;
          while (row && !row.querySelector("img")) row = row.parentElement;
          target = row?.querySelector("img");
          if (target) break;
        }
        if (!target) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (!target) throw new Error("Executor MacPaint image did not appear");
      target.id = "visual-executor-image";
    },
  },
  {
    name: "sys-properties",
    win: true,
    open: async () => {
      const v = await import("/sdk/system/files.ts");
      const p = await import("/shell/file-manager/properties-window.ts");
      await p.showProperties(await v.stat("/Home/Documents"));
    },
  },
  // Dialogs + the Run dialog are mountWindow windows now (yore-window.yore-dialog
  // / yore-window.yore-window[app="run"]), not native <dialog> body floaters.
  {
    name: "sys-run",
    shoot: ".yore-window[app='run']",
    preserveFocus: true,
    reloadBeforeOpen: true,
    open: async () => {
      void (await import("/shell/run-dialog.ts")).openRunDialog("https://example.com");
    },
  },
  {
    name: "sys-run-suggestions",
    shoot: ".yore-window[app='run']",
    preserveFocus: true,
    reloadBeforeOpen: true,
    fillAfterOpen: {
      selector: ".yore-window[app='run'] input",
      value: "te",
    },
    waitAfterKey: {
      selector: ".yore-popup",
      count: 1,
    },
    open: async () => {
      void (await import("/shell/run-dialog.ts")).openRunDialog();
    },
  },
  // The picker is customDialog content — shoot its host yore-window (the inner
  // .yore-file-picker wrap lives in the dialog's shadow; solo-hiding would hide
  // its host and the paint gate correctly rejects the shot).
  {
    name: "sys-file-picker",
    shoot: ".yore-window.yore-dialog-resizable",
    open: async () => {
      void (await import("/sdk/system/dialog/internal/file-picker.ts")).pickPath({
        title: "Choose a file",
        startPath: "/Home",
      });
    },
  },
  {
    name: "sys-quick-look",
    shoot: ".yore-surface#yore-quick-look",
    open: async () => {
      const v = await import("/sdk/system/files.ts");
      const q = await import("/shell/file-manager/quick-look.ts");
      await q.openQuickLook(await v.stat("/Home/Documents"));
    },
  },
  {
    name: "sys-quick-look-image",
    shoot: ".yore-surface#yore-quick-look",
    open: async () => {
      const v = await import("/sdk/system/files.ts");
      const q = await import("/shell/file-manager/quick-look.ts");
      const path = "/Home/Documents/Visual Baseline.svg";
      await v.write(path, {
        type: "image",
        creator: "brush",
        body:
          "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#d9e7ff"/><circle cx="60" cy="60" r="36" fill="#335d9b"/><path d="M120 30h90v60h-90z" fill="#f4c95d"/></svg>',
          ),
      });
      await q.openQuickLook(await v.stat(path));
    },
  },
  {
    name: "sys-version-history-image",
    shoot: ".yore-window.yore-dialog",
    open: async () => {
      const v = await import("/sdk/system/files.ts");
      const history = await import("/shell/file-manager/version-history.ts");
      const path = "/Home/Documents/Versioned Visual.svg";
      const image = (fill) =>
        "data:image/svg+xml," +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="72"><rect width="180" height="72" fill="${String(fill)}"/><circle cx="45" cy="36" r="22" fill="#335d9b"/><path d="M90 18h68v36H90z" fill="#f4c95d"/></svg>`,
        );
      await v.write(path, { type: "image", creator: "brush", body: image("#d9e7ff") });
      const entry = await v.write(path, {
        type: "image",
        creator: "brush",
        body: image("#efd9ff"),
      });
      void history.openVersionHistory(entry);

      let viewButton;
      for (let attempt = 0; attempt < 100 && !viewButton; attempt++) {
        viewButton = [...document.querySelectorAll(".yore-window-body")]
          .flatMap((body) => [...(body.shadowRoot?.querySelectorAll("button") ?? [])])
          .find((button) => button.textContent.trim() === "View");
        if (!viewButton) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (!viewButton) throw new Error("Version History View button did not appear");
      viewButton.click();
      for (let attempt = 0; attempt < 100; attempt++) {
        const preview = [...document.querySelectorAll(".yore-window-body")].some((body) =>
          body.shadowRoot?.querySelector('img[alt="Version preview"]'),
        );
        if (preview) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      for (const body of document.querySelectorAll(".yore-window-body")) {
        for (const element of body.shadowRoot?.querySelectorAll("div") ?? []) {
          if (
            element.children.length === 0 &&
            /\d{1,2}\/\d{1,2}\/\d{4},/.test(element.textContent)
          ) {
            element.textContent = "8/16/2003, 12:00:00 PM";
            break;
          }
        }
      }
    },
  },
  {
    name: "sys-dialog-alert",
    shoot: ".yore-window.yore-dialog",
    open: async () => {
      void (await import("/sdk/system/dialog.ts")).alertDialog("Your changes have been saved.", {
        title: "Saved",
      });
    },
  },
  {
    name: "sys-dialog-confirm",
    shoot: ".yore-window.yore-dialog",
    open: async () => {
      void (await import("/sdk/system/dialog.ts")).confirmDialog("Move this item to the Trash?", {
        title: "Confirm",
      });
    },
  },
  {
    name: "sys-dialog-prompt",
    shoot: ".yore-window.yore-dialog",
    open: async () => {
      void (await import("/sdk/system/dialog.ts")).promptDialog("New name:", {
        title: "Rename",
        defaultValue: "untitled.txt",
      });
    },
  },
  {
    name: "sys-taskbar-cold",
    shoot: "#yore-taskbar, yore-taskbar",
    reloadBeforeOpen: true,
    open: async () => {},
  },
  {
    name: "sys-taskbar",
    shoot: "#yore-taskbar, yore-taskbar",
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-taskbar-start-hover",
    shoot: "#yore-taskbar, yore-taskbar",
    hoverAfterOpen: "#yore-start-button, yore-start-button",
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-taskbar-quick-launch-hover",
    shoot: "#yore-taskbar, yore-taskbar",
    hoverAfterOpen: "#yore-quick-launch [data-id], .yore-quick-launch yore-quick-launch-icon",
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-taskbar-window-hover",
    shoot: "#yore-taskbar, yore-taskbar",
    hoverAfterOpen: '#yore-tasks [id^="yore-task-button-"], yore-task-button',
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-taskbar-desktop-switcher-hover",
    shoot: "#yore-taskbar, yore-taskbar",
    hoverAfterOpen: '#yore-desktop-pager [role="radio"], .yore-desktop-pager .yore-pager-cell',
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-taskbar-show-desktop-hover",
    shoot: "#yore-taskbar, yore-taskbar",
    hoverAfterOpen: "#yore-show-desktop, yore-show-desktop",
    open: openTaskbarWithCalc,
  },
  {
    name: "sys-context-menu",
    shoot: ".yore-context-menu",
    preserveFocus: true,
    open: async () => {
      (await import("/sdk/gui/menu.ts")).openContextMenu(420, 320, [
        { label: "Open" },
        { label: "Get Info" },
        { separator: true },
        { label: "Move to Trash" },
      ]);
    },
  },
  {
    name: "sys-context-menu-rich",
    shoot: ".yore-context-menu",
    preserveFocus: true,
    keyAfterOpen: "ArrowRight",
    keyDelayMs: 300,
    waitAfterKey: { selector: ".yore-context-menu", count: 2 },
    open: async () => {
      const [{ openContextMenu }, toolkit] = await Promise.all([
        import("/sdk/gui/menu.ts"),
        import("/sdk/gui/toolkit.ts"),
      ]);
      /** @param {string} name */
      const icon = (name) =>
        typeof toolkit.Widget.prototype.semantics === "function"
          ? new toolkit.Icon(name)
          : `px-${name}`;
      openContextMenu(420, 320, [
        {
          label: "Open With",
          icon: icon("apps"),
          items: [
            { label: "Text Editor", icon: icon("edit") },
            { label: "Browser", icon: icon("browser") },
          ],
        },
        { label: "Properties", icon: icon("info-box") },
        { separator: true },
        { label: "Unavailable", icon: icon("close"), disabled: true },
      ]);
    },
  },
  {
    name: "sys-start-menu",
    shoot: "#yore-start-menu, yore-start-menu",
    preserveFocus: true,
    open: async () => {
      const button = document.querySelector("#yore-start-button, yore-start-button");
      if (button instanceof HTMLElement) button.click();
      return Promise.resolve();
    },
  },
  {
    name: "sys-start-menu-submenu",
    shoot: "#yore-start-menu, yore-start-menu",
    preserveFocus: true,
    keyAfterOpen: "ArrowRight",
    keyDelayMs: 300,
    open: async () => {
      const button = document.querySelector("#yore-start-button, yore-start-button");
      if (button instanceof HTMLElement) button.click();
      return Promise.resolve();
    },
  },
  // Network Status window (tray Status…). Offline/not-connected chrome —
  // Connect button, no progress/error/stats. ensureOnline() no longer opens
  // this window (connect feedback is a toast); open it explicitly.
  {
    name: "sys-network-dialup",
    win: true,
    // The fresh-user baseline has a pre-existing asynchronous Quick Launch
    // rebuild that can leave unrelated taskbar pins mid-transition after the
    // preceding 100+ scenes. Reload like the dedicated cold-taskbar scene so
    // this capture measures Network Status, not accumulated gallery state.
    reloadBeforeOpen: true,
    open: async () => {
      // openNetworkStatus moved to network/tray.ts when the YoreNet chrome was
      // split out of the fabric (#843). run.sh serves an OLD worktree while
      // running the CURRENT script, so fall back to the pre-split home or every
      // cross-ref baseline of this window silently goes missing.
      const n = await import("/shell/tray/yorenet.ts").catch(
        () => import("/sdk/system/yorenet.ts"),
      );
      // The before-arm module used a different exported ABI from the maintained module.
      if (!("openNetworkStatus" in n) || typeof n.openNetworkStatus !== "function")
        throw new Error("Network status opener unavailable");
      await Reflect.apply(n.openNetworkStatus, n, []);
      const w = document.querySelector('.yore-window[app="network"]');
      if (w) {
        w.removeAttribute("data-pre-scene");
        w.classList.remove("minimized");
      }
    },
  },
  {
    name: "mail-compose",
    win: true,
    open: async () => {
      const r = await import("/sdk/system/apps.ts");
      const mail = await r.loadAppModule("mail");
      await mail.openCompose({
        to: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
        toName: "Ada Lovelace",
        subject: "Lunch Thursday?",
        body: "Are you free around noon?",
      });
    },
  },
  {
    name: "calendar-editor",
    win: true,
    open: async () => {
      const [{ mountToolkitWindow }, { createEditorDriver }, { buildCalendarEditorView }] =
        await Promise.all([
          import("/sdk/system/windows/toolkit-app.ts"),
          import("/apps/calendar/calendar-editor-window.ts"),
          import("/apps/calendar/editor-view.ts"),
        ]);
      const start = new Date(2003, 7, 31, 9, 0, 0, 0).getTime();
      const seed = {
        id: null,
        title: "",
        location: "",
        notes: "",
        category: "personal",
        allDay: false,
        dtStart: start,
        dtEnd: start + 60 * 60 * 1000,
        recur: null,
        exdates: [],
        overrides: {},
        attendees: [],
      };
      let driver;
      const mounted = await mountToolkitWindow(
        {
          app: "calendar",
          title: "calendar-editor:visual",
          label: "NEW EVENT",
          utility: true,
          minimized: true,
          noMaximize: true,
          minWidth: 460,
          minHeight: 420,
          isolated: true,
          width: 520,
          height: 620,
        },
        (chrome) => {
          if (createEditorDriver.length > 1) {
            const view = buildCalendarEditorView(chrome, {
              isNew: true,
              onSave: () => {},
              onCancel: () => {},
              onDelete: () => {},
            });
            // The pre-refactor driver takes a host supplied by its old view API.
            if (!("withFormHost" in view) || typeof view.withFormHost !== "function")
              throw new Error("Calendar legacy form host unavailable");
            Reflect.apply(view.withFormHost, view, [
              (/** @type {unknown} */ host) => {
                driver = /** @type {unknown} */ (
                  Reflect.apply(createEditorDriver, undefined, [host, seed])
                );
              },
            ]);
            return view;
          }
          driver = createEditorDriver(seed);
          return buildCalendarEditorView(chrome, {
            form: driver.root,
            isNew: true,
            onSave: () => {},
            onCancel: () => {},
            onDelete: () => {},
          });
        },
      );
      (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);
    },
  },
  // The IM app is `buzz` (formerly buddies — same view modules). There is
  // deliberately NO buzz-im scene: an IM window needs a signed-on lobby
  // session (real network — the sign-on ceremony joins Trystero rooms), so
  // offline the flow only ever shows Sign On, which phase 1's `buzz` shot
  // already captures. Exercise IM windows on a preview deploy instead.
  {
    name: "buzz-getinfo",
    win: true,
    open: async () => {
      const [{ mountToolkitWindow }, { buildGetinfoView }, { identiconSvg }] = await Promise.all([
        import("/sdk/system/windows/toolkit-app.ts"),
        import("/apps/buzz/dialogs.ts"),
        import("/sdk/std/identicon.ts"),
      ]);
      const pubkey = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
      const mounted = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Get Info",
          label: "Get Info",
          minimized: true,
          noMaximize: true,
          noResize: true,
        },
        (chrome) =>
          buildGetinfoView(chrome, {
            pubkey,
            iconSvg: identiconSvg(pubkey, 48),
            warningLevel: Promise.resolve(0),
          }),
      );
      (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);
    },
  },
  {
    name: "buzz-prefs",
    win: true,
    open: async () => {
      const [{ mountToolkitWindow }, { buildPrefsView }] = await Promise.all([
        import("/sdk/system/windows/toolkit-app.ts"),
        import("/apps/buzz/dialogs.ts"),
      ]);
      const mounted = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Buzz Preferences",
          label: "Buzz Preferences",
          minimized: true,
          utility: true,
          noMinimize: true,
          noMaximize: true,
          noTaskButton: true,
          noResize: true,
        },
        (chrome) =>
          buildPrefsView(chrome, {
            read: () => ({
              screenName: "Screenshot Bot",
              profile: "",
              soundsEnabled: true,
              sendReadReceipts: true,
              shareActivity: true,
            }),
            onSave: () => {},
            onClose: () => {},
          }),
      );
      (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);
    },
  },
  {
    name: "buzz-away",
    win: true,
    open: async () => {
      const [{ mountToolkitWindow }, { buildAwayView }] = await Promise.all([
        import("/sdk/system/windows/toolkit-app.ts"),
        import("/apps/buzz/dialogs.ts"),
      ]);
      const mounted = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Edit Away Message",
          label: "Edit Away Message",
          minimized: true,
          noMaximize: true,
          noResize: true,
        },
        (chrome) =>
          buildAwayView(chrome, {
            read: () => "I am away from my computer right now.",
            onConfirm: () => {},
            onClose: () => {},
          }),
      );
      (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);
    },
  },
  {
    name: "buzz-invite",
    win: true,
    open: async () => {
      const [{ mountToolkitWindow }, { buildInviteView }] = await Promise.all([
        import("/sdk/system/windows/toolkit-app.ts"),
        import("/apps/buzz/dialogs.ts"),
      ]);
      const mounted = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Chat Invitation",
          label: "Chat Invitation",
          minimized: true,
          noMaximize: true,
          noResize: true,
        },
        (chrome) =>
          buildInviteView(chrome, {
            fromName: "Ada Lovelace",
            roomSlug: "analytical-engine",
            password: null,
            onAccept: () => {},
            onClose: () => {},
          }),
      );
      (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);
    },
  },
  {
    name: "share-info",
    win: true,
    open: async () => {
      const s = await import("/sdk/net/yorelink/share.ts");
      void s
        .makeShareInfo({
          app: "text",
          role: "host",
          link: "text:join?s=demo&k=demo",
          parentWin: null,
          onStop: () => {},
        })
        .open();
    },
  },
];

for (const sc of SCENES) {
  if (wanted && !wanted.has(sc.name)) continue;
  currentLabel = sc.name;
  try {
    if (sc.reloadBeforeOpen) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await ready();
      await page.evaluate(() => import("/sdk/system/keyboard.ts"));
      if (TASKBAR_EDGE) {
        await page.evaluate(async (edge) => {
          const taskbar = await import("/shell/taskbar/edge.ts");
          taskbar.applyEdge(edge, { persist: false });
        }, TASKBAR_EDGE);
      }
      await page.waitForFunction(() => {
        /** @param {string} selector */
        const visible = (selector) => {
          const element = document.querySelector(selector);
          if (!element) return false;
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.right > 0 &&
            rect.bottom > 0 &&
            rect.left < innerWidth &&
            rect.top < innerHeight
          );
        };
        return (
          document.querySelectorAll("#yore-quick-launch .px-icon, .yore-quick-launch .px-icon")
            .length >= 4 &&
          visible("#yore-clock, yore-clock") &&
          (document.documentElement.classList.contains("mobile") ||
            visible("#yore-show-desktop, yore-show-desktop"))
        );
      });
      await page.addStyleTag({ content: FREEZE }).catch(() => {});
      await page.evaluate(() => document.fonts.ready).catch(() => {});
      await page.waitForTimeout(300);
    }
    // A floater can open beneath the pointer position left behind by an app
    // capture, immediately switching from keyboard-current to hover styling.
    // Park it away from every scene so main/current start from the same input
    // modality and menu highlights are deterministic.
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      document.querySelectorAll(".yore-window").forEach((w) => {
        w.setAttribute("data-pre-scene", "");
      });
    });
    await page.evaluate(sc.open);
    const sel = sc.win ? ".yore-window:not([data-pre-scene]):not(.minimized)" : sc.shoot;
    await page.waitForSelector(sel, { timeout: 6000 });
    if (sc.hoverAfterOpen) await hoverWithoutScroll(sc.hoverAfterOpen);
    if (sc.fillAfterOpen) {
      await page.locator(sc.fillAfterOpen.selector).fill(sc.fillAfterOpen.value);
    }
    if (sc.keyAfterOpen) {
      await page.waitForTimeout(sc.keyDelayMs);
      await page.keyboard.press(sc.keyAfterOpen);
    }
    if (sc.waitAfterKey) {
      await page.waitForFunction(
        ({ selector, count }) =>
          [...document.querySelectorAll(selector)].filter((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          }).length >= count,
        sc.waitAfterKey,
        { timeout: 3000 },
      );
    }
    await page.waitForTimeout(SETTLE_MS);
    if (sc.reloadBeforeOpen) {
      await page.waitForFunction(() => {
        /** @param {string} selector */
        const inViewport = (selector) => {
          const element = document.querySelector(selector);
          if (!element) return false;
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.right > 0 &&
            rect.bottom > 0 &&
            rect.left < innerWidth &&
            rect.top < innerHeight
          );
        };
        return (
          inViewport("#yore-clock, yore-clock") &&
          (document.documentElement.classList.contains("mobile") ||
            inViewport("#yore-show-desktop, yore-show-desktop"))
        );
      });
    }
    await freezeShadows();
    await page.waitForTimeout(120);
    const handle = await page.$(sel);
    await shootEl(handle, sc.name, { solo: true, preserveFocus: sc.preserveFocus });
    await shootDesktop(sc.name);
  } catch (e) {
    errors[sc.name] = String(e?.message || e).split("\n")[0];
  } finally {
    // Close floaters/dialogs/menus + any windows opened by the scene.
    await page.keyboard.press("Escape").catch(() => {});
    await page
      .evaluate(async () => {
        // The retained Start menu owns one reusable surface. Detaching that
        // surface behind its controller leaves subsequent open calls pointing
        // at a disconnected zero-height node. Close it through its public
        // lifecycle instead; only ephemeral floaters are safe to remove here.
        await import("/shell/taskbar/start-menu.ts")
          .then((menu) => {
            menu.closeStartMenu();
          })
          .catch(() => {});
        document.querySelectorAll("dialog.yore-dialog").forEach((d) => {
          d.remove();
        });
        document
          .querySelectorAll(
            ".yore-context-menu,.yore-file-picker,.yore-surface#yore-quick-look,.yore-modal-host,.yore-dialog-sheet-dim",
          )
          .forEach((e) => {
            e.remove();
          });
        const sceneWindows = [...document.querySelectorAll(".yore-window:not([data-pre-scene])")];
        try {
          const { closeWindow } = await import("/sdk/system/windows.ts");
          const { windowAt } = await import("/sdk/platform/renderer/dom/window.ts");
          await Promise.all(
            sceneWindows.map((element) => {
              const window = windowAt(element);
              return window ? closeWindow(window) : Promise.resolve();
            }),
          );
        } catch {
          sceneWindows.forEach((windowElement) => {
            windowElement.remove();
          });
        }
        document.querySelectorAll(".yore-window[data-pre-scene]").forEach((w) => {
          w.removeAttribute("data-pre-scene");
        });
      })
      .catch(() => {});
    await page.waitForTimeout(250);
  }
}

await writeFile(
  `${String(OUT)}/manifest.json`,
  JSON.stringify(
    {
      base: BASE,
      viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      colorScheme:
        COLOR_SCHEME === "dark"
          ? "dark"
          : COLOR_SCHEME === "no-preference"
            ? "no-preference"
            : "light",
      accent: ACCENT,
      taskbarEdge: TASKBAR_EDGE || "bottom",
      mobileMode: MOBILE_MODE || "auto",
      count: shot.length,
      shot,
      suspect,
      errors,
      pageErrors,
    },
    null,
    2,
  ),
);
await browser.close();
const errCount = Object.keys(errors).length;
console.log(
  `shot ${String(shot.length)} window(s) → ${String(OUT)}` +
    (errCount ? `  (${String(errCount)} skipped/failed — see manifest.json)` : ""),
);
for (const [name, why] of Object.entries(suspect)) console.warn(`  SUSPECT ${name}: ${why}`);
for (const pe of pageErrors) console.warn(`  PAGE ERROR during ${pe.during}: ${pe.error}`);
