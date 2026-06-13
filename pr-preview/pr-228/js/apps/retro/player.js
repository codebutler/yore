// Runs inside the Retro app's same-origin iframe (player.html). Owns the
// EmulatorJS instance and bridges it to the parent app over postMessage:
//
//   parent → player:  { cmd: "load", core, name, rom: ArrayBuffer }
//                     { cmd: "pause" } { cmd: "resume" } { cmd: "reset" }
//                     { cmd: "save-state", slot } { cmd: "load-state", slot }
//                     { cmd: "set-muted", muted }
//   player → parent:  { type: "player-ready" }   — page loaded, can accept "load"
//                     { type: "game-started" }   — core booted, game running
//
// Plain classic script (not a module) — EmulatorJS's loader.js is itself
// loaded via a <script> tag and reads config from window globals.

(function () {
  "use strict";

  var emulator = null;

  // pc is fully self-contained — no remote fetches, ever. EmulatorJS has
  // two phone-home paths (an update check via fetch, and a missing-core
  // CDN failsafe via XHR); everything it needs is vendored, so block ALL
  // cross-origin requests from this document rather than hand-editing the
  // vendored source.
  function isRemote(url) {
    try {
      var u = new URL(url, window.location.href);
      return (
        (u.protocol === "http:" || u.protocol === "https:") && u.origin !== window.location.origin
      );
    } catch {
      return false;
    }
  }
  var realFetch = window.fetch.bind(window);
  window.fetch = function (url, opts) {
    if (typeof url === "string" && isRemote(url)) {
      // A quiet 404 rather than a rejection — EmulatorJS's update check
      // doesn't catch rejections, which would surface as page errors.
      console.warn("Blocked remote fetch:", url);
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return realFetch(url, opts);
  };
  var realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (typeof url === "string" && isRemote(url)) {
      throw new Error("Remote fetch disabled (pc is self-contained)");
    }
    return realOpen.apply(this, arguments);
  };

  function send(msg) {
    window.parent.postMessage(msg, window.location.origin);
  }

  function loadGame(core, name, rom) {
    // EmulatorJS reads its config from window globals (untyped — go
    // through an `any` view of window).
    var w = /** @type {any} */ (window);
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
      emulator = w.EJS_emulator;
      send({ type: "game-started" });
    };
    var script = document.createElement("script");
    script.src = "../../../vendor/emulatorjs/data/loader.js";
    document.body.appendChild(script);
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== window.location.origin) return;
    var msg = e.data || {};
    switch (msg.cmd) {
      case "load":
        loadGame(msg.core, msg.name, msg.rom);
        break;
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
        if (emulator) emulator.gameManager.quickSave(msg.slot || 1);
        break;
      case "load-state":
        if (emulator) emulator.gameManager.quickLoad(msg.slot || 1);
        break;
      case "set-muted":
        if (emulator) {
          emulator.muted = !!msg.muted;
          emulator.setVolume(msg.muted ? 0 : emulator.volume);
        }
        break;
    }
  });

  send({ type: "player-ready" });
})();
