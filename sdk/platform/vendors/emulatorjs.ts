// sdk/platform/vendors/emulatorjs.ts — EmulatorJS vendor wrapper (#627
// Phase 3 §5). Moved verbatim (same globals, same load order, same script
// tag) out of js/apps/retro/player.ts, the script player.html runs inside
// the Retro app's same-origin iframe — that file is now DOM-free program
// code like every other ported app file, so the third-party glue lives
// here instead: EmulatorJS's loader.js ships no types and reads its whole
// configuration off `window` globals, and it is itself pulled in by a plain
// `<script>` tag appended at runtime (per CLAUDE.md, vendored JS comes in as
// a global script, never from a CDN).
//
// Same posture as mediapipe.ts: `window`/`document`/the untyped upstream
// surface are named ONCE here, behind a DOM-free `EmulatorJsHandle` the guest
// script drives (`sdk/platform/iframe-host.ts` covers the other half of that
// document — the postMessage bridge and the block-remote-requests guard).
//
// `bootEmulatorJs` is single-shot by construction: the Retro app swaps in a
// fresh iframe per game because EmulatorJS cannot hot-swap content, so this
// runs at most once per document.

/** Everything the guest script does to a booted EmulatorJS instance, with no
 *  vendor object (or DOM type) crossing back out. */
export interface EmulatorJsHandle {
  pause(): void;
  play(): void;
  restart(): void;
  quickSave(slot: number): void;
  quickLoad(slot: number): void;
  /** Mute/unmute — mirrors EmulatorJS's own two-step (flag + volume). */
  setMuted(muted: boolean): void;
}

export interface EmulatorJsBootOptions {
  /** CSS selector of the in-document mount point (EJS_player). */
  playerSelector: string;
  /** Core id, e.g. "snes" (EJS_core). */
  core: string;
  /** Title shown by the player chrome (EJS_gameName). */
  gameName: string;
  /** The ROM bytes; wrapped in a blob URL for EJS_gameUrl. */
  rom: ArrayBuffer;
  /** Player background (EJS_backgroundColor). */
  backgroundColor: string;
  /** Fires once the core has booted; `null` when EmulatorJS published no
   *  instance (upstream sets the global just before calling this). */
  onGameStart(emulator: EmulatorJsHandle | null): void;
}

/** The slice of EmulatorJS's own emulator object this wrapper touches — the
 *  upstream bundle is untyped, so it is described once, here. */
interface EjsEmulator {
  pause(): void;
  play(): void;
  muted: boolean;
  volume: number;
  setVolume(v: number): void;
  gameManager: {
    restart(): void;
    quickSave(slot: number): void;
    quickLoad(slot: number): void;
  };
}

interface EjsWindow extends Window {
  EJS_player?: string;
  EJS_core?: string;
  EJS_gameName?: string;
  EJS_gameUrl?: string;
  EJS_pathtodata?: string;
  EJS_DEBUG_XX?: boolean;
  EJS_disableAutoLang?: boolean;
  EJS_startOnLoaded?: boolean;
  EJS_backgroundColor?: string;
  EJS_onGameStart?: () => void;
  EJS_emulator?: EjsEmulator;
}

// Resolved off this module's own URL — the same `vendor/emulatorjs/data/`
// directory the guest document used to reach with a document-relative path,
// and equally subpath-safe under a PR preview. EJS_DEBUG_XX makes loader.js
// use the unminified data/src/ files, which is what we vendor (the .min build
// isn't in the repo).
const DATA_BASE = new URL("../../../vendor/emulatorjs/data/", import.meta.url).href;

function wrap(emulator: EjsEmulator): EmulatorJsHandle {
  return {
    pause: () => emulator.pause(),
    play: () => emulator.play(),
    restart: () => emulator.gameManager.restart(),
    quickSave: (slot) => emulator.gameManager.quickSave(slot),
    quickLoad: (slot) => emulator.gameManager.quickLoad(slot),
    setMuted: (muted) => {
      emulator.muted = !!muted;
      emulator.setVolume(muted ? 0 : emulator.volume);
    },
  };
}

/** Configure the EmulatorJS globals and append its loader script, booting one
 *  game in this document. */
export function bootEmulatorJs(opts: EmulatorJsBootOptions): void {
  // EmulatorJS reads its config from window globals.
  const w = window as EjsWindow;
  w.EJS_player = opts.playerSelector;
  w.EJS_core = opts.core;
  w.EJS_gameName = opts.gameName;
  w.EJS_gameUrl = URL.createObjectURL(new Blob([opts.rom]));
  w.EJS_pathtodata = DATA_BASE;
  w.EJS_DEBUG_XX = true;
  // Skip the auto-localization fetch (we don't vendor data/localization/).
  w.EJS_disableAutoLang = false;
  w.EJS_startOnLoaded = true;
  w.EJS_backgroundColor = opts.backgroundColor;
  w.EJS_onGameStart = function () {
    const emulator = w.EJS_emulator;
    opts.onGameStart(emulator ? wrap(emulator) : null);
  };
  const script = document.createElement("script");
  script.src = `${DATA_BASE}loader.js`;
  document.body.appendChild(script);
}
