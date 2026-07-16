// js/apps/retro/player.ts — runs inside the Retro app's same-origin iframe
// (player.html). Owns the EmulatorJS instance and bridges it to the parent
// app over postMessage:
//
//   parent → player:  { cmd: "load", core, name, rom: ArrayBuffer }
//                     { cmd: "pause" } { cmd: "resume" } { cmd: "reset" }
//                     { cmd: "save-state", slot } { cmd: "load-state", slot }
//                     { cmd: "set-muted", muted }
//   player → parent:  { type: "player-ready" }   — page loaded, can accept "load"
//                     { type: "game-started" }   — core booted, game running
//
// Loaded as `<script type="module" src="player.ts">` from player.html — a
// standalone ES module compilation root (never imported from index.ts/view.ts;
// it's the whole document's script), registered directly in
// tsconfig.drivers.json's `files` list like the other DOM drivers.
// EmulatorJS's loader.js is itself loaded via a plain <script> tag appended at
// runtime and reads its config from window globals (untyped upstream — no
// vendored types), so those globals are typed once here at the seam
// (EjsWindow/EjsEmulator) rather than cast per access.

(function () {
  "use strict";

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
  interface LoadMsg {
    cmd: "load";
    core: string;
    name: string;
    rom: ArrayBuffer;
  }
  interface SlotMsg {
    cmd: "save-state" | "load-state";
    slot?: number;
  }
  interface MutedMsg {
    cmd: "set-muted";
    muted: boolean;
  }
  interface SimpleMsg {
    cmd: "pause" | "resume" | "reset";
  }
  type PlayerMsg = LoadMsg | SlotMsg | MutedMsg | SimpleMsg;

  let emulator: EjsEmulator | null = null;

  // pc is fully self-contained — no remote fetches, ever. EmulatorJS has
  // two phone-home paths (an update check via fetch, and a missing-core
  // CDN failsafe via XHR); everything it needs is vendored, so block ALL
  // cross-origin requests from this document rather than hand-editing the
  // vendored source.
  function isRemote(url: string): boolean {
    try {
      const u = new URL(url, window.location.href);
      return (
        (u.protocol === "http:" || u.protocol === "https:") && u.origin !== window.location.origin
      );
    } catch {
      return false;
    }
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = function (url: RequestInfo | URL, opts?: RequestInit): Promise<Response> {
    if (typeof url === "string" && isRemote(url)) {
      // A quiet 404 rather than a rejection — EmulatorJS's update check
      // doesn't catch rejections, which would surface as page errors.
      console.warn("Blocked remote fetch:", url);
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return realFetch(url, opts);
  };
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    if (typeof url === "string" && isRemote(url)) {
      throw new Error("Remote fetch disabled (pc is self-contained)");
    }
    (realOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
  };

  function send(msg: { type: string }): void {
    window.parent.postMessage(msg, window.location.origin);
  }

  function loadGame(core: string, name: string, rom: ArrayBuffer): void {
    // EmulatorJS reads its config from window globals.
    const w = window as EjsWindow;
    // The parent swaps in a fresh iframe per game (EmulatorJS can't
    // hot-swap), so this only ever runs once per document.
    w.EJS_player = "#game";
    w.EJS_core = core;
    w.EJS_gameName = name;
    w.EJS_gameUrl = URL.createObjectURL(new Blob([rom]));
    // Relative to this iframe (js/apps/retro/) — keeps PR-preview subpaths
    // working. EJS_DEBUG_XX makes loader.js use the unminified data/src/
    // files, which is what we vendor (the .min build isn't in the repo).
    w.EJS_pathtodata = "../../../vendor/emulatorjs/data/";
    w.EJS_DEBUG_XX = true;
    // Skip the auto-localization fetch (we don't vendor data/localization/).
    w.EJS_disableAutoLang = false;
    w.EJS_startOnLoaded = true;
    w.EJS_backgroundColor = "#000000";
    w.EJS_onGameStart = function () {
      emulator = w.EJS_emulator ?? null;
      send({ type: "game-started" });
    };
    const script = document.createElement("script");
    script.src = "../../../vendor/emulatorjs/data/loader.js";
    document.body.appendChild(script);
  }

  window.addEventListener("message", function (e: MessageEvent) {
    if (e.origin !== window.location.origin) return;
    const msg = (e.data || {}) as Partial<PlayerMsg>;
    switch (msg.cmd) {
      case "load": {
        const m = msg as LoadMsg;
        loadGame(m.core, m.name, m.rom);
        break;
      }
      case "pause":
        if (emulator) emulator.pause();
        break;
      case "resume":
        if (emulator) emulator.play();
        break;
      case "reset":
        if (emulator) emulator.gameManager.restart();
        break;
      case "save-state":
        if (emulator) emulator.gameManager.quickSave((msg as SlotMsg).slot || 1);
        break;
      case "load-state":
        if (emulator) emulator.gameManager.quickLoad((msg as SlotMsg).slot || 1);
        break;
      case "set-muted":
        if (emulator) {
          const muted = (msg as MutedMsg).muted;
          emulator.muted = !!muted;
          emulator.setVolume(muted ? 0 : emulator.volume);
        }
        break;
    }
  });

  send({ type: "player-ready" });
})();
