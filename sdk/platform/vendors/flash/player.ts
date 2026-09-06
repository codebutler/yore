// Runs inside the renderer-owned Flash capability iframe (player.html). Owns the
// Ruffle player element and bridges it to the parent app over postMessage:
//
//   parent → player:  { cmd: "load", name, swf: ArrayBuffer }
//                     { cmd: "play" } { cmd: "pause" } { cmd: "rewind" }
//   player → parent:  { type: "player-ready" }   — page loaded, can accept "load"
//                     { type: "movie-started" }  — first frame rendered
//                     { type: "movie-error", message }
//
// The TypeScript bridge is loaded as a module. Ruffle's ruffle.js is itself
// loaded as a classic <script> tag and reads config from a window global.

(function () {
  "use strict";

  // Ruffle's ruffle.js has no vendored types — its player element and
  // window-global config are typed once here at the seam (same posture as
  // EmulatorJS's equivalent platform-owned bridge).
  interface RufflePlayer {
    id: string;
    addEventListener: (arg0: string, arg1: { (): void; (): void }) => void;
    load: (arg0: string) => Promise<void>;
    play: () => void;
    pause: () => void;
  }
  interface RuffleInstance {
    createPlayer(): RufflePlayer;
  }
  interface RuffleWindow extends Window {
    RufflePlayer?: {
      config?: Record<string, unknown>;
      newest?: () => RuffleInstance;
    };
  }

  var player: RufflePlayer | null = null;
  var swfUrl: string | null = null;

  // pc is fully self-contained — no remote fetches, ever. Block ALL
  // cross-origin requests from this document rather than trusting the
  // vendored source has none (same guard as the Retro app's player.js).
  function isRemote(url: string | URL) {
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
      console.warn("Blocked remote fetch:", url);
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return realFetch(url, opts);
  };
  var realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    if (typeof url === "string" && isRemote(url)) {
      throw new Error("Remote fetch disabled (pc is self-contained)");
    }
    return (realOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
  };

  function send(msg: { type: string; message?: string }) {
    window.parent.postMessage(msg, window.location.origin);
  }

  function loadMovie(name: string, swf: BlobPart) {
    // Ruffle reads its config from a window global — typed via RuffleWindow.
    var w = window as RuffleWindow;
    w.RufflePlayer = w.RufflePlayer || {};
    w.RufflePlayer.config = {
      autoplay: "on",
      unmuteOverlay: "visible",
      contextMenu: "off",
      warnOnUnsupportedContent: false,
      backgroundColor: "#000000",
    };
    var script = document.createElement("script");
    script.src = "../../../../vendor/ruffle/ruffle.js";
    script.onload = function () {
      var ruffle = w.RufflePlayer!.newest!();
      player = ruffle.createPlayer();
      player!.id = "player";
      document.getElementById("game")?.appendChild(player as unknown as Node);
      player!.addEventListener("loadeddata", function () {
        send({ type: "movie-started" });
      });
      player!.addEventListener("error", function () {
        send({ type: "movie-error", message: "Ruffle couldn’t play “" + name + "”." });
      });
      swfUrl = URL.createObjectURL(new Blob([swf]));
      player!.load(swfUrl).catch(function (err: unknown) {
        send({
          type: "movie-error",
          message: String((err instanceof Error && err.message) || err),
        });
      });
    };
    document.body.appendChild(script);
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== window.location.origin) return;
    var msg = e.data || {};
    switch (msg.cmd) {
      case "load":
        loadMovie(msg.name, msg.swf);
        break;
      case "play":
        if (player) player.play();
        break;
      case "pause":
        if (player) player.pause();
        break;
      case "rewind":
        // Ruffle re-loads the same URL from the start — cheap since it's a
        // local blob URL already resident in the worker's memory.
        if (player && swfUrl) player.load(swfUrl);
        break;
    }
  });

  send({ type: "player-ready" });
})();
