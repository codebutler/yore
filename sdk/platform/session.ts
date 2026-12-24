/** A session ends only after its application and host owners have settled. */
export type SessionAction = "logoff" | "restart" | "reset";
/** What is done to the computer itself, where the desktop is its own: turned
 *  off, started again, or put to sleep with the session as it is. */
export type ComputerAction = "shutdown" | "reboot" | "sleep";

export interface SessionHost {
  endSession(action: SessionAction): Promise<void>;
  /** False where the data is not the desktop's to erase: "reset" is not offered. */
  readonly canReset?: false;
  /** The computer, where it is this desktop's to turn off. */
  readonly computer?: {
    /** What it can do and the user may, as far as is known by now. */
    offered(): readonly ComputerAction[];
    /** Does it, asking about unsaved work first. Also returns when the user
     *  would rather not. */
    act(action: ComputerAction): Promise<void>;
  };
}

let current: SessionHost | null = null;

export function bindSessionHost(host: SessionHost): () => void {
  if (current) throw new Error("Session host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

export function endSession(action: SessionAction): Promise<void> {
  if (!current) return Promise.reject(new Error("Session transitions are not available"));
  return current.endSession(action);
}

/** Whether everything on this computer can be erased from here. */
export const canResetSession = (): boolean => current !== null && current.canReset !== false;

/** What can be done to the computer from here: nothing in a browser, or in a
 *  window of another desktop. */
export const computerActions = (): readonly ComputerAction[] => current?.computer?.offered() ?? [];

export function actOnComputer(action: ComputerAction): Promise<void> {
  if (!current?.computer)
    return Promise.reject(new Error("The computer is not this desktop's to turn off"));
  return current.computer.act(action);
}

/** First request wins, including synchronous reentry. Never reset or relaunch
 * after failed shutdown; every caller observes the original failure. */
export function createSessionHost(owners: {
  stop(): Promise<void>;
  reset(): Promise<void>;
  restart(action: SessionAction): void | Promise<void>;
}): SessionHost {
  let transition: Promise<void> | null = null;
  return {
    endSession(action) {
      return (transition ??= Promise.resolve().then(async () => {
        await owners.stop();
        if (action === "reset") await owners.reset();
        await owners.restart(action);
      }));
    },
  };
}
