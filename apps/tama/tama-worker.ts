// Tama's emulation worker — owns the TamaLIB wasm instance so the CPU loop
// never touches the main thread (.claude/rules/workers.md). Protocol with
// store.ts (all messages are plain-data; big payloads transfer):
//
//   in:  { t:"init", rom: ArrayBuffer, state: ArrayBuffer | null }
//        { t:"button", btn: 0|1|2, down: boolean }   (held press)
//        { t:"tap", btn: 0|1|2 }                     (timed press+release)
//        { t:"save" }                                (reply with a snapshot)
//   out: { t:"ready" } | { t:"error", message }
//        { t:"frame", rows: ArrayBuffer(16×u32), icons: ArrayBuffer(8×u8) }
//        { t:"sound", freq: number }                 (Hz; -1 = silent)
//        { t:"state", buf: ArrayBuffer, reason: "auto" | "request" }
//
// Pacing lives in the wasm (tama_run steps only while emulated time lags
// the wall clock — see vendor/tamalib/tama_wasm.c), so the pump interval
// here only bounds output latency, not emulation speed.

export {}; // isolate this worker's globals (`scope`) from other worker scripts

interface TamaModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _tama_rom_buffer(): number;
  _tama_rom_buffer_size(): number;
  _tama_init(byteLen: number): number;
  _tama_run(maxInstructions: number): number;
  _tama_button(btn: number, pressed: number): void;
  _tama_screen(): number;
  _tama_icons(): number;
  _tama_frame(): number;
  _tama_sound(): number;
  _tama_state_buffer(): number;
  _tama_state_size(): number;
  _tama_save(): void;
  _tama_load(): number;
}

type InMsg =
  | { t: "init"; rom: ArrayBuffer; state: ArrayBuffer | null }
  | { t: "button"; btn: number; down: boolean }
  | { t: "tap"; btn: number }
  | { t: "save" };

const scope = self as unknown as {
  onmessage: ((e: { data: InMsg }) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
};

const PUMP_MS = 16; // output latency bound (~60 Hz poll)
const RUN_BUDGET = 200000; // instructions per pump — plenty for catch-up
const TAP_MS = 90; // synthetic press length (keyboard / click taps)
const AUTOSAVE_MS = 20000;

let mod: TamaModule | null = null;
let lastFrame = -1;
let lastSound = -1;
let pump: ReturnType<typeof setInterval> | null = null;
let autosave: ReturnType<typeof setInterval> | null = null;
const tapTimers = new Map<number, ReturnType<typeof setTimeout>>();

function postState(reason: "auto" | "request"): void {
  if (!mod) return;
  mod._tama_save();
  const at = mod._tama_state_buffer();
  const buf = mod.HEAPU8.slice(at, at + mod._tama_state_size()).buffer;
  scope.postMessage({ t: "state", buf, reason }, [buf]);
}

function tick(): void {
  if (!mod) return;
  mod._tama_run(RUN_BUDGET);

  const frame = mod._tama_frame();
  if (frame !== lastFrame) {
    lastFrame = frame;
    const rowsAt = mod._tama_screen() >> 2;
    const rows = mod.HEAPU32.slice(rowsAt, rowsAt + 16).buffer;
    const iconsAt = mod._tama_icons();
    const icons = mod.HEAPU8.slice(iconsAt, iconsAt + 8).buffer;
    scope.postMessage({ t: "frame", rows, icons }, [rows, icons]);
  }

  const sound = mod._tama_sound();
  if (sound !== lastSound) {
    lastSound = sound;
    scope.postMessage({ t: "sound", freq: sound });
  }
}

async function init(rom: ArrayBuffer, state: ArrayBuffer | null): Promise<void> {
  const factory = (await import("../../../vendor/tamalib/tamalib.mjs")) as unknown as {
    default: () => Promise<TamaModule>;
  };
  const m = await factory.default();

  const bytes = new Uint8Array(rom);
  if (bytes.byteLength > m._tama_rom_buffer_size()) {
    scope.postMessage({ t: "error", message: "ROM too large" });
    return;
  }
  m.HEAPU8.set(bytes, m._tama_rom_buffer());
  const rc = m._tama_init(bytes.byteLength);
  if (rc !== 0) {
    scope.postMessage({ t: "error", message: `emulator init failed (${rc})` });
    return;
  }

  if (state) {
    const snap = new Uint8Array(state);
    if (snap.byteLength === m._tama_state_size()) {
      m.HEAPU8.set(snap, m._tama_state_buffer());
      // A stale/corrupt snapshot fails the magic check and boots fresh.
      m._tama_load();
    }
  }

  mod = m;
  pump = setInterval(tick, PUMP_MS);
  autosave = setInterval(() => postState("auto"), AUTOSAVE_MS);
  scope.postMessage({ t: "ready" });
}

scope.onmessage = (e) => {
  const msg = e.data;
  switch (msg.t) {
    case "init":
      if (pump !== null) clearInterval(pump);
      if (autosave !== null) clearInterval(autosave);
      lastFrame = -1;
      lastSound = -1;
      init(msg.rom, msg.state).catch((err: unknown) => {
        scope.postMessage({ t: "error", message: String(err) });
      });
      break;
    case "button":
      mod?._tama_button(msg.btn, msg.down ? 1 : 0);
      break;
    case "tap": {
      if (!mod) break;
      const prev = tapTimers.get(msg.btn);
      if (prev !== undefined) clearTimeout(prev);
      mod._tama_button(msg.btn, 1);
      tapTimers.set(
        msg.btn,
        setTimeout(() => {
          tapTimers.delete(msg.btn);
          mod?._tama_button(msg.btn, 0);
        }, TAP_MS),
      );
      break;
    }
    case "save":
      postState("request");
      break;
  }
};
