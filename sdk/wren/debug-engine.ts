import { defined as checkedInvariant } from "./invariants.ts";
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
import type { WrenWasm } from "./wasm.ts";

/** The wasm exports this engine reads (the loaded module). Frame/variable
 *  reads and every command are only valid while the hook is stopped inside
 *  `stop`. */
export type DebugExports = Omit<WrenWasm, "interpret" | "wren_vm_new">;

/** What the engine posts to the client (worker-protocol.ts carries them). */
export type DebugMessage =
  | { type: "paused"; pause: RawDebugPause }
  | { type: "debugReply"; reply: DebugReply }
  | { type: "syncCall"; name: string; arg: string; context?: number }
  | { type: "syncCallBin"; name: string; arg: Uint8Array; context?: number }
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
  stop(reason: number, line: number, context?: number): number;
  /** A host call from code a command runs (see wren_host.c's host_call_sync). */
  callSync(name: string, arg: string, context?: number): string;
  /** The error the last sync call failed with ("" for none), taken once. */
  takeSyncError(): string;
  callBinSync(name: string, arg: Uint8Array, context?: number): Uint8Array;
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
    const text = module.utf8ToString(ptr);
    strings.push(text);
    ptr += module.utf8Length(text) + 1;
  }
  return { strings, end: ptr };
}

function withString<T>(module: DebugExports, text: string, run: (ptr: number) => T): T {
  const bytes = module.utf8Length(text) + 1;
  const ptr = module.malloc(bytes);
  module.writeUtf8(text, ptr, bytes);
  try {
    return run(ptr);
  } finally {
    module.free(ptr);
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
): DebugEngine {
  const words = new Int32Array(control);
  // Polls are reported only when they change, so a long run stays readable.
  let lastPoll = -1;
  const trace = (text: string) => {
    if (tracing) send({ type: "trace", text });
  };
  let version = -1;
  // A sync host call's error, taken by wren_host.c right after the call
  // (host_take_error, main.ts's takeError).
  let syncError = "";
  module.wren_debug_enable(id, offset);
  module.wren_debug_stop_on_errors(id, stopOnErrors ? 1 : 0);

  function syncBreakpoints() {
    const next = readBreakpoints(words, version);
    if (!next) return;
    module.wren_debug_clear_breakpoints(id);
    for (const line of next.lines) module.wren_debug_add_breakpoint(id, line);
    version = next.version;
  }

  function variable(fields: string[]): WrenDebugVariable {
    return {
      name: checkedInvariant(fields[0], "required fields[0]"),
      type: checkedInvariant(fields[1], "required fields[1]"),
      value: checkedInvariant(fields[2], "required fields[2]"),
      children: Number(fields[3]) || 0,
    };
  }

  function variables(frame: number): WrenDebugVariable[] {
    const list: WrenDebugVariable[] = [];
    const count = module.wren_debug_variable_count(id, frame);
    for (let i = 0; i < count; i++) {
      // "name\0type\0value\0children\0", overwritten by the next read.
      const ptr = module.wren_debug_variable(id, frame, i);
      if (ptr) list.push(variable(readStrings(module, ptr, 4).strings));
    }
    return list;
  }

  function snapshot(reason: number, line: number, context?: number): RawDebugPause {
    const frames: RawDebugFrame[] = [];
    const count = Math.min(module.wren_debug_frame_count(id), MAX_FRAMES);
    for (let frame = 0; frame < count; frame++) {
      frames.push({
        function: module.utf8ToString(module.wren_debug_frame_function(id, frame)),
        module: module.utf8ToString(module.wren_debug_frame_module(id, frame)),
        line: module.wren_debug_frame_line(id, frame),
        variables: variables(frame),
      });
    }
    const stopReason = STOP_REASONS[reason] ?? "pause";
    return {
      ...(context !== undefined ? { context } : {}),
      reason: stopReason,
      line,
      ...(stopReason === "error"
        ? { message: module.utf8ToString(module.wren_debug_error(id)) }
        : {}),
      frames,
      globals: variables(-1),
    };
  }

  function evaluate(frame: number, source: string, expression: boolean): WrenEvaluation {
    const ptr = withString(module, source, (src) =>
      module.wren_debug_evaluate(id, frame, src, expression ? 1 : 0),
    );
    // "result\0type\0value\0children\0handle\0"
    const [result, type, value, children, handle] = readStrings(module, ptr, 5).strings;
    if (result !== "0") {
      // The value is the error: a compile message, or the runtime error
      // (a string, shown quoted).
      const message =
        type === "String"
          ? checkedInvariant(value, "required value").replace(/^"|"$/g, "")
          : checkedInvariant(value, "required value");
      return { ok: false, kind: result === "1" ? "compile" : "runtime", message };
    }
    const index = Number(handle);
    return {
      ok: true,
      value: variable([
        "",
        checkedInvariant(type, "required type"),
        checkedInvariant(value, "required value"),
        checkedInvariant(children, "required children"),
      ]),
      ref: index >= 0 ? { root: { kind: "result", handle: index }, path: [] } : null,
    };
  }

  function children(ref: WrenValueRef): WrenDebugVariable[] {
    const root = ref.root;
    const a = root.kind === "frame" ? root.frame : 0;
    const b =
      root.kind === "frame" ? root.index : root.kind === "global" ? root.index : root.handle;
    const ptr = withString(module, ref.path.join(","), (path) =>
      module.wren_debug_children(id, ROOT_KINDS[root.kind], a, b, path),
    );
    const count = module.wren_debug_children_count();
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
          result: SET_LINE_RESULTS[module.wren_debug_set_line(id, command.line)] ?? "not-stopped",
        };
      case "interpret":
        return {
          op: "interpret",
          result: withString(module, command.source, (src) => module.wren_debug_interpret(id, src)),
        };
      case "replace": {
        const code = withString(module, command.target, (target) =>
          withString(module, command.source, (src) =>
            module.wren_vm_replace_methods(id, target, src),
          ),
        );
        return {
          op: "replace",
          code,
          detail: module.utf8ToString(module.wren_vm_replace_detail()),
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
      module.wren_debug_set_offset(id, offset);
    },
    arm(armed, stepInto = false) {
      // A pause requested while nothing ran must not stop the next program.
      const pending = Atomics.exchange(words, PAUSE, 0);
      syncBreakpoints();
      module.wren_debug_arm(id, armed ? 1 : 0, armed && stepInto ? 1 : 0);
      lastPoll = -1;
      trace(`arm(${String(armed)}) stepInto=${String(stepInto)} pauseWordWas=${String(pending)}`);
    },
    poll() {
      syncBreakpoints();
      const pause = Atomics.load(words, PAUSE);
      if (pause !== lastPoll) trace(`poll pause=${String(pause)}`);
      lastPoll = pause;
      return pause;
    },
    stop(reason, line, context) {
      trace(`stop reason=${String(STOP_REASONS[reason] ?? reason)} line=${String(line)}`);
      Atomics.store(words, PAUSE, 0);
      // Cleared before the report, so a resume can never be lost to it.
      Atomics.store(words, RESUME, 0);
      send({ type: "paused", pause: snapshot(reason, line, context) });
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
          send({
            type: "paused",
            pause: snapshot(reason, module.wren_debug_frame_line(id, 0), context),
          });
        }
      }
      module.wren_debug_release_results(id);
      syncBreakpoints();
      return Atomics.load(words, RESUME);
    },
    takeSyncError() {
      const error = syncError;
      syncError = "";
      return error;
    },
    callSync(name, arg, context) {
      Atomics.store(words, SYNC, 0);
      send({ type: "syncCall", name, arg, context });
      const { bytes, flags } = awaitSync();
      const text = new TextDecoder().decode(bytes);
      if (flags) {
        syncError = text;
        return "";
      }
      return text;
    },
    callBinSync(name, arg, context) {
      Atomics.store(words, SYNC, 0);
      send({ type: "syncCallBin", name, arg, context });
      const { bytes, flags } = awaitSync();
      if (flags) {
        syncError = new TextDecoder().decode(bytes);
        return new Uint8Array(0);
      }
      return bytes;
    },
  };
}
