// The worker half of the Wren debugger (Wrench W2). It runs on the VM's own
// thread, inside the line hook of vendor/wren/wren_host.c: `poll` answers
// the hook's periodic check for pause requests and breakpoint edits, and
// `stop` reports a stop and blocks the thread until the client resumes it.
//
// Blocking is `Atomics.wait` on the control block (debug-protocol.ts), the
// same way the WASI bridge parks a worker. It is never used on the main
// thread, where waiting is forbidden: only worker VMs get an engine.

import {
  PAUSE,
  RESUME,
  STOP_REASONS,
  readBreakpoints,
  type RawDebugFrame,
  type RawDebugPause,
  type WrenDebugVariable,
} from "./debug-protocol.ts";

/** The wasm exports this engine reads. Frame/variable reads are only valid
 *  while the hook is stopped inside `stop`. */
export type DebugExports = {
  _wren_debug_enable(id: number, offset: number): void;
  _wren_debug_set_offset(id: number, offset: number): void;
  _wren_debug_arm(id: number, armed: number): void;
  _wren_debug_clear_breakpoints(id: number): void;
  _wren_debug_add_breakpoint(id: number, line: number): void;
  _wren_debug_frame_count(id: number): number;
  _wren_debug_frame_line(id: number, frame: number): number;
  _wren_debug_frame_module(id: number, frame: number): number;
  _wren_debug_frame_function(id: number, frame: number): number;
  _wren_debug_variable_count(id: number, frame: number): number;
  _wren_debug_variable(id: number, frame: number, index: number): number;
  UTF8ToString(ptr: number): string;
  lengthBytesUTF8(text: string): number;
};

export type DebugEngine = {
  /** Compiled lines at or below this belong to the bootstrap or an earlier interpret. */
  setOffset(offset: number): void;
  /** Called around each interpret the caller asked to debug. */
  arm(armed: boolean): void;
  /** The hook's periodic check. Nonzero = a pause was requested. */
  poll(): number;
  /** Reports a stop, blocks until resumed, returns the resume code. */
  stop(reason: number, line: number): number;
};

/** Deep recursion stops long before this; the snapshot stays bounded. */
const MAX_FRAMES = 256;

export function createDebugEngine(
  module: DebugExports,
  id: number,
  control: SharedArrayBuffer,
  offset: number,
  report: (pause: RawDebugPause) => void,
): DebugEngine {
  const words = new Int32Array(control);
  let version = -1;
  module._wren_debug_enable(id, offset);

  function syncBreakpoints() {
    const next = readBreakpoints(words, version);
    if (!next) return;
    module._wren_debug_clear_breakpoints(id);
    for (const line of next.lines) module._wren_debug_add_breakpoint(id, line);
    version = next.version;
  }

  function variables(frame: number): WrenDebugVariable[] {
    const list: WrenDebugVariable[] = [];
    const count = module._wren_debug_variable_count(id, frame);
    for (let i = 0; i < count; i++) {
      // "name\0type\0value\0", overwritten by the next read.
      let ptr = module._wren_debug_variable(id, frame, i);
      if (!ptr) continue;
      const name = module.UTF8ToString(ptr);
      ptr += module.lengthBytesUTF8(name) + 1;
      const type = module.UTF8ToString(ptr);
      ptr += module.lengthBytesUTF8(type) + 1;
      list.push({ name, type, value: module.UTF8ToString(ptr) });
    }
    return list;
  }

  function snapshot(reason: number, line: number): RawDebugPause {
    const frames: RawDebugFrame[] = [];
    const count = Math.min(module._wren_debug_frame_count(id), MAX_FRAMES);
    for (let frame = 0; frame < count; frame++) {
      frames.push({
        function: module.UTF8ToString(module._wren_debug_frame_function(id, frame)),
        module: module.UTF8ToString(module._wren_debug_frame_module(id, frame)),
        line: module._wren_debug_frame_line(id, frame),
        variables: variables(frame),
      });
    }
    return { reason: STOP_REASONS[reason] ?? "pause", line, frames, globals: variables(-1) };
  }

  return {
    setOffset(offset) {
      module._wren_debug_set_offset(id, offset);
    },
    arm(armed) {
      // A pause requested while nothing ran must not stop the next program.
      Atomics.store(words, PAUSE, 0);
      syncBreakpoints();
      module._wren_debug_arm(id, armed ? 1 : 0);
    },
    poll() {
      syncBreakpoints();
      return Atomics.load(words, PAUSE);
    },
    stop(reason, line) {
      Atomics.store(words, PAUSE, 0);
      // Cleared before the report, so a resume can never be lost to it.
      Atomics.store(words, RESUME, 0);
      report(snapshot(reason, line));
      while (Atomics.load(words, RESUME) === 0) Atomics.wait(words, RESUME, 0);
      syncBreakpoints();
      return Atomics.load(words, RESUME);
    },
  };
}
