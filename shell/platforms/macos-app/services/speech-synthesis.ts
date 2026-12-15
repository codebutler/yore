// The speech synthesis worker: every voice engine (SAM, eSpeak, DECtalk,
// Pico, Flite, MacinTalk) renders there, off the drawing thread. Bun starts
// it by its URL; in a Bun-built package that URL names the program the
// build compiled in (scripts/native/scriptc/standalone/module-workers.ts),
// and the engines' wasm and voice files are staged where their URLs point.
// Given to an app whose code reaches the synthesis client; its worker ends
// when the app quits.

import { webWorker } from "../../../../sdk/platform/web-worker.ts";
import { synthesisWorkers } from "../../../../sdk/system/speech/internal/synthesis-worker-factory.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindSpeechSynthesis: SingleAppBinding = () =>
  // A preloaded test host owns its worker factories for the whole realm
  // (scripts/test-preload.js), as the Bun desktop also allows; nothing else
  // in the macOS app binds this one.
  synthesisWorkers.bound()
    ? () => {}
    : synthesisWorkers.bind(() =>
        webWorker(
          new Worker(
            new URL("../../../../sdk/system/speech/internal/synthesis-worker.ts", import.meta.url),
            { type: "module" },
          ),
        ),
      );
export default bindSpeechSynthesis;
