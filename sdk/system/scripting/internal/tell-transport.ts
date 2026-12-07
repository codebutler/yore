// Remote `tell()` transport installed inside an isolated app worker realm
// (`docs/app-isolation.md` §9). On the main thread this remains null and
// `sdk/system/scripting/apps.ts` runs `createAppDispatcher` directly; inside
// an app worker (`app-worker.ts`) it forwards `tell()` / typed-client calls
// to main over the worker RPC channel.

import type { JsonValue } from "../../../std/json-value.ts";
import type { Program } from "../../program/internal/program.ts";

export interface RemoteTellOptions {
  readonly timeout?: number;
  readonly window?: string;
}

export interface MainTellOptions extends RemoteTellOptions {
  readonly program?: Program;
}

export type ScriptingTellTransport = (
  id: string,
  verb: string,
  args: JsonValue | null,
  opts: RemoteTellOptions | null,
) => Promise<JsonValue>;

export type MainTellHandler = (
  id: string,
  verb: string,
  args: JsonValue | null,
  opts?: MainTellOptions,
) => Promise<JsonValue>;

let transport: ScriptingTellTransport | null = null;
let mainHandler: MainTellHandler | null = null;

/** Install the remote `tell` transport for an isolated worker realm. */
export function setScriptingTellTransport(fn: ScriptingTellTransport): () => void {
  transport = fn;
  return () => {
    if (transport === fn) transport = null;
  };
}

/** The active remote `tell` transport, or null on the main thread. */
export function scriptingTellTransport(): ScriptingTellTransport | null {
  return transport;
}

/** Register the desktop host's main-thread `tell` handler for worker RPCs
 *  without coupling standalone single-app hosts to the scripting dispatcher. */
export function setMainTellHandler(fn: MainTellHandler): () => void {
  mainHandler = fn;
  return () => {
    if (mainHandler === fn) mainHandler = null;
  };
}

/** The registered main-thread `tell` handler, or null in standalone hosts. */
export function mainTellHandler(): MainTellHandler | null {
  return mainHandler;
}
