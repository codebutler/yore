// The worker half of the Wren debugger (Wrench W2, F18). It runs on the VM's
// own thread, inside the hooks of vendor/wren/wren_host.c: `poll` answers the
// line hook's periodic check for pause requests and breakpoint edits, and
// `stop` reports a stop and blocks the thread until the client resumes it.
//
// Blocking is `Atomics.wait` on the control block (debug-protocol.ts), the
// same way the WASI bridge parks a worker. It is never used on the main
// thread, where waiting is forbidden: only worker VMs get an engine.
//
// While stopped, the client's commands (evaluate, expand, set next statement,
// a hot swap) arrive through the mailbox and run here, on the stopped thread.
// Code they run that calls a host method calls it synchronously (`callSync`):
// the call is posted to the page and this thread waits for the answer.

import {
  COMMAND,
  PAUSE,
  RESUME,
  SET_LINE_RESULTS,
  STOP_REASONS,
  SYNC,
  readBreakpoints,
  readMailbox,
  readMailboxText,
  type DebugCommand,
  type DebugReply,
  type RawDebugFrame,
  type RawDebugPause,
  type WrenDebugVariable,
  type WrenEvaluation,
  type WrenValueRef,
} from "./debug-protocol.ts";
import { TAKE_ERROR } from "./host-source.ts";

/** The wasm exports this engine reads. Frame/variable reads and every
 *  command are only valid while the hook is stopped inside `stop`. */
export type DebugExports = {
  _wren_debug_enable(id: number, offset: number): void;
  _wren_debug_set_offset(id: number, offset: number): void;
  _wren_debug_arm(id: number, armed: number, stepInto: number): void;
  _wren_debug_clear_breakpoints(id: number): void;
  _wren_debug_add_breakpoint(id: number, line: number): void;
  _wren_debug_frame_count(id: number): number;
  _wren_debug_frame_line(id: number, frame: number): number;
  _wren_debug_frame_module(id: number, frame: number): number;
  _wren_debug_frame_function(id: number, frame: number): number;
  _wren_debug_variable_count(id: number, frame: number): number;
  _wren_debug_variable(id: number, frame: number, index: number): number;
  _wren_debug_error(id: number): number;
  _wren_debug_set_line(id: number, line: number): number;
  _wren_debug_interpret(id: number, source: number): number;
  _wren_debug_evaluate(id: number, frame: number, source: number, expression: number): number;
  _wren_debug_release_results(id: number): void;
  _wren_debug_children(id: number, kind: number, a: number, b: number, path: number): number;
  _wren_debug_children_count(): number;
  _wren_debug_stop_on_errors(id: number, on: number): void;
  _wren_vm_replace_methods(id: number, target: number, source: number): number;
  _wren_vm_replace_detail(): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  UTF8ToString(ptr: number): string;
  lengthBytesUTF8(text: string): number;
  stringToUTF8(text: string, ptr: number, maxBytes: number): void;
};

/** What the engine posts to the client (worker-protocol.ts carries them). */
export type DebugMessage =
  | { type: "paused"; pause: RawDebugPause }
  | { type: "debugReply"; reply: DebugReply }
  | { type: "syncCall"; name: string; arg: string }
  | { type: "syncCallBin"; name: string; arg: Uint8Array }
  // A trace line, only when the client asked for them (ClientDebug.trace).
  | { type: "trace"; text: string };

export type DebugEngine = {
  /** Compiled lines at or below this belong to the bootstrap or an earlier interpret. */
  setOffset(offset: number): void;
  /** Called around each interpret the caller asked to debug. `stepInto`:
   *  its first line of the caller's source stops (InterpretOptions.stepInto). */
  arm(armed: boolean, stepInto?: boolean): void;
  /** The hook's periodic check. Nonzero = a pause was requested. */
  poll(): number;
  /** Reports a stop, services commands, blocks until resumed, returns the resume code. */
  stop(reason: number, line: number): number;
  /** A host call from code a command runs (see wren_host.c's host_call_sync). */
  callSync(name: string, arg: string): string;
  callBinSync(name: string, arg: Uint8Array): Uint8Array;
};

/** Deep recursion stops long before this; the snapshot stays bounded. */
const MAX_FRAMES = 256;

/** Reads `count` NUL-terminated strings starting at `ptr`. */
function readStrings(
  module: DebugExports,
  ptr: number,
  count: number,
): { strings: string[]; end: number } {
  const strings: string[] = [];
  for (let i = 0; i < count; i++) {
    const text = module.UTF8ToString(ptr);
    strings.push(text);
    ptr += module.lengthBytesUTF8(text) + 1;
  }
  return { strings, end: ptr };
}

function withString<T>(module: DebugExports, text: string, run: (ptr: number) => T): T {
  const bytes = module.lengthBytesUTF8(text) + 1;
  const ptr = module._malloc(bytes);
  module.stringToUTF8(text, ptr, bytes);
  try {
    return run(ptr);
  } finally {
    module._free(ptr);
  }
}

const ROOT_KINDS = { frame: 0, global: 1, result: 2 } as const;

export function createDebugEngine(
  module: DebugExports,
  id: number,
  control: SharedArrayBuffer,
  mailbox: SharedArrayBuffer,
  offset: number,
  send: (message: DebugMessage) => void,
  stopOnErrors = false,
  tracing = false,
  beforeInterpret?: () => void,
): DebugEngine {
  const words = new Int32Array(control);
  // Polls are reported only when they change, so a long run stays readable.
  let lastPoll = -1;
  const trace = (text: string) => {
    if (tracing) send({ type: "trace", text });
  };
  let version = -1;
  // A sync host call's error, for the TAKE_ERROR call the stdlib's wrapper
  // makes right after a failed call.
  let syncError = "";
  module._wren_debug_enable(id, offset);
  module._wren_debug_stop_on_errors(id, stopOnErrors ? 1 : 0);

  function syncBreakpoints() {
    const next = readBreakpoints(words, version);
    if (!next) return;
    module._wren_debug_clear_breakpoints(id);
    for (const line of next.lines) module._wren_debug_add_breakpoint(id, line);
    version = next.version;
  }

  function variable(fields: string[]): WrenDebugVariable {
    return {
      name: fields[0]!,
      type: fields[1]!,
      value: fields[2]!,
      children: Number(fields[3]) || 0,
    };
  }

  function variables(frame: number): WrenDebugVariable[] {
    const list: WrenDebugVariable[] = [];
    const count = module._wren_debug_variable_count(id, frame);
    for (let i = 0; i < count; i++) {
      // "name\0type\0value\0children\0", overwritten by the next read.
      const ptr = module._wren_debug_variable(id, frame, i);
      if (ptr) list.push(variable(readStrings(module, ptr, 4).strings));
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
    const stopReason = STOP_REASONS[reason] ?? "pause";
    return {
      reason: stopReason,
      line,
      ...(stopReason === "error"
        ? { message: module.UTF8ToString(module._wren_debug_error(id)) }
        : {}),
      frames,
      globals: variables(-1),
    };
  }

  function evaluate(frame: number, source: string, expression: boolean): WrenEvaluation {
    const ptr = withString(module, source, (src) =>
      module._wren_debug_evaluate(id, frame, src, expression ? 1 : 0),
    );
    // "result\0type\0value\0children\0handle\0"
    const [result, type, value, children, handle] = readStrings(module, ptr, 5).strings;
    if (result !== "0") {
      // The value is the error: a compile message, or the runtime error
      // (a string, shown quoted).
      const message = type === "String" ? value!.replace(/^"|"$/g, "") : value!;
      return { ok: false, kind: result === "1" ? "compile" : "runtime", message };
    }
    const index = Number(handle);
    return {
      ok: true,
      value: variable(["", type!, value!, children!]),
      ref: index >= 0 ? { root: { kind: "result", handle: index }, path: [] } : null,
    };
  }

  function children(ref: WrenValueRef): WrenDebugVariable[] {
    const root = ref.root;
    const a = root.kind === "frame" ? root.frame : 0;
    const b =
      root.kind === "frame" ? root.index : root.kind === "global" ? root.index : root.handle;
    const ptr = withString(module, ref.path.join(","), (path) =>
      module._wren_debug_children(id, ROOT_KINDS[root.kind], a, b, path),
    );
    const count = module._wren_debug_children_count();
    const { strings } = readStrings(module, ptr, count * 4);
    const list: WrenDebugVariable[] = [];
    for (let i = 0; i < count; i++) list.push(variable(strings.slice(i * 4, i * 4 + 4)));
    return list;
  }

  function service(command: DebugCommand): DebugReply {
    switch (command.op) {
      case "evaluate":
        return {
          op: "evaluate",
          result: evaluate(command.frame, command.source, command.expression),
        };
      case "children":
        return { op: "children", children: children(command.ref) };
      case "setLine":
        return {
          op: "setLine",
          result: SET_LINE_RESULTS[module._wren_debug_set_line(id, command.line)] ?? "not-stopped",
        };
      case "interpret":
        beforeInterpret?.();
        return {
          op: "interpret",
          result: withString(module, command.source, (src) =>
            module._wren_debug_interpret(id, src),
          ),
        };
      case "replace": {
        const code = withString(module, command.target, (target) =>
          withString(module, command.source, (src) =>
            module._wren_vm_replace_methods(id, target, src),
          ),
        );
        return {
          op: "replace",
          code,
          detail: module.UTF8ToString(module._wren_vm_replace_detail()),
        };
      }
    }
  }

  /** Blocks until the page answers a sync host call; returns its message. */
  function awaitSync(): { bytes: Uint8Array; flags: number } {
    while (Atomics.load(words, SYNC) === 0) Atomics.wait(words, SYNC, 0);
    return readMailbox(mailbox);
  }

  return {
    setOffset(offset) {
      module._wren_debug_set_offset(id, offset);
    },
    arm(armed, stepInto = false) {
      // A pause requested while nothing ran must not stop the next program.
      const pending = Atomics.exchange(words, PAUSE, 0);
      syncBreakpoints();
      module._wren_debug_arm(id, armed ? 1 : 0, armed && stepInto ? 1 : 0);
      lastPoll = -1;
      trace(`arm(${armed}) stepInto=${stepInto} pauseWordWas=${pending}`);
    },
    poll() {
      syncBreakpoints();
      const pause = Atomics.load(words, PAUSE);
      if (pause !== lastPoll) trace(`poll pause=${pause}`);
      lastPoll = pause;
      return pause;
    },
    stop(reason, line) {
      trace(`stop reason=${STOP_REASONS[reason] ?? reason} line=${line}`);
      Atomics.store(words, PAUSE, 0);
      // Cleared before the report, so a resume can never be lost to it.
      Atomics.store(words, RESUME, 0);
      send({ type: "paused", pause: snapshot(reason, line) });
      for (;;) {
        while (Atomics.load(words, RESUME) === 0) Atomics.wait(words, RESUME, 0);
        const code = Atomics.load(words, RESUME);
        if (code !== COMMAND) break;
        let reply: DebugReply;
        try {
          reply = service(JSON.parse(readMailboxText(mailbox).text) as DebugCommand);
        } finally {
          // Ready for the next command before the reply can prompt one.
          Atomics.store(words, RESUME, 0);
        }
        send({ type: "debugReply", reply });
        // A moved frame is a new stop: report where it is now.
        if (reply.op === "setLine" && reply.result === "moved") {
          send({ type: "paused", pause: snapshot(reason, module._wren_debug_frame_line(id, 0)) });
        }
      }
      module._wren_debug_release_results(id);
      syncBreakpoints();
      return Atomics.load(words, RESUME);
    },
    callSync(name, arg) {
      if (name === TAKE_ERROR) {
        const error = syncError;
        syncError = "";
        return error;
      }
      Atomics.store(words, SYNC, 0);
      send({ type: "syncCall", name, arg });
      const { bytes, flags } = awaitSync();
      const text = new TextDecoder().decode(bytes);
      if (flags) {
        syncError = text;
        return "";
      }
      return text;
    },
    callBinSync(name, arg) {
      Atomics.store(words, SYNC, 0);
      send({ type: "syncCallBin", name, arg });
      const { bytes, flags } = awaitSync();
      if (flags) {
        syncError = new TextDecoder().decode(bytes);
        return new Uint8Array(0);
      }
      return bytes;
    },
  };
}
