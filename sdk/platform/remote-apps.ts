// Apps that run in processes of their own. Bound where each app is a program
// of the computer's (Linux): a script's call to another app then goes to that
// app's process. Elsewhere every app runs in this one and there is none.

/** What is asked of an app: an operation of the app dispatcher
 *  (`scripting/internal/remote-dispatch.ts`), with JSON arguments. */
export interface RemoteAppCall {
  readonly operation: string;
  readonly args: readonly unknown[];
  /** Bytes one argument is, beside the JSON. */
  readonly bytes?: Uint8Array;
}

export interface RemoteAppAnswer {
  readonly value: unknown;
  /** Bytes the answer is, beside the JSON. */
  readonly bytes?: Uint8Array;
}

/** Where an app runs: in this process, in one of its own that takes calls, or
 *  as another program, which takes none. */
export type AppPlace = "here" | "elsewhere" | "program";

export interface RemoteAppsHost {
  place(id: string): AppPlace;
  /** Which of `ids` run now, wherever they do. */
  running(ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** Starts app `id` in its own process, with its window or (`told`) without
   *  one; resolves once it takes calls. */
  start(id: string, told: boolean): Promise<void>;
  /** Asks running app `id`. `forward` lets it bring a window forward, when
   *  this program is the one the user is in. */
  call(id: string, call: RemoteAppCall, forward: boolean): Promise<RemoteAppAnswer>;
  /** Ends app `id`'s process at once. */
  kill(id: string): Promise<void>;
}

/** The app was ended, or ended itself, before it answered. */
export class RemoteAppGone extends Error {
  override name = "RemoteAppGone";
}

let current: RemoteAppsHost | null = null;

export function bindRemoteAppsHost(host: RemoteAppsHost): () => void {
  if (current) throw new Error("The other apps are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function remoteAppsHost(): RemoteAppsHost | null {
  return current;
}
