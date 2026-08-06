// js/apps/retro/player.ts — runs inside the Retro app's same-origin iframe
// (player.html). Bridges EmulatorJS to the parent app over postMessage:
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
// it's the whole document's script). DOM-free like every other ported program
// file (#627): both halves of what this document needs are platform
// capabilities — the postMessage handshake plus the "block every cross-origin
// fetch/XHR" guard from `sdk/platform/iframe-host.ts` (shared byte-identical
// plumbing with flash/player.ts), and EmulatorJS itself — an untyped upstream
// bundle configured through `window` globals and pulled in by a runtime
// `<script>` tag — from the `sdk/platform/vendors/emulatorjs.ts` wrapper,
// which hands back the DOM-free `EmulatorJsHandle` driven below.

import {
  blockRemoteRequests,
  sendToParent,
  onParentMessage,
} from "../../../sdk/platform/iframe-host.ts";
import { bootEmulatorJs, type EmulatorJsHandle } from "../../../sdk/platform/vendors/emulatorjs.ts";

(function () {
  "use strict";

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

  let emulator: EmulatorJsHandle | null = null;

  // pc is fully self-contained — no remote fetches, ever. EmulatorJS has
  // two phone-home paths (an update check via fetch, and a missing-core
  // CDN failsafe via XHR); everything it needs is vendored, so block ALL
  // cross-origin requests from this document rather than hand-editing the
  // vendored source.
  blockRemoteRequests();

  function send(msg: { type: string }): void {
    sendToParent(msg);
  }

  function loadGame(core: string, name: string, rom: ArrayBuffer): void {
    // The parent swaps in a fresh iframe per game (EmulatorJS can't
    // hot-swap), so this only ever runs once per document.
    bootEmulatorJs({
      playerSelector: "#game",
      core,
      gameName: name,
      rom,
      backgroundColor: "#000000",
      onGameStart(emu) {
        emulator = emu;
        send({ type: "game-started" });
      },
    });
  }

  onParentMessage(function (data: unknown) {
    const msg = (data || {}) as Partial<PlayerMsg>;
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
        if (emulator) emulator.restart();
        break;
      case "save-state":
        if (emulator) emulator.quickSave((msg as SlotMsg).slot || 1);
        break;
      case "load-state":
        if (emulator) emulator.quickLoad((msg as SlotMsg).slot || 1);
        break;
      case "set-muted":
        if (emulator) emulator.setMuted((msg as MutedMsg).muted);
        break;
    }
  });

  send({ type: "player-ready" });
})();
