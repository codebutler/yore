// The computer's own clock and time zone, where a host lets them be set
// (Linux).

export interface SystemClock {
  /** The time zone, by its name (`Europe/Berlin`). */
  readonly zone: string;
  /** Whether the network sets the clock; null where nothing here can. */
  readonly network: boolean | null;
  /** Whether it was right by the network at the last look. */
  readonly synchronized: boolean;
}

export interface SystemClockHost {
  /** Hears the clock's settings now and at each change; null while they
   *  cannot be read. */
  follow(changed: (clock: SystemClock | null) => void): () => void;
  zones(): Promise<readonly string[]>;
  // Each resolves with whether it was done: the user may not allow it.
  setZone(zone: string): Promise<boolean>;
  setNetwork(on: boolean): Promise<boolean>;
  /** Sets the clock, which the network does not. */
  setTime(time: Date): Promise<boolean>;
}

let current: SystemClockHost | null = null;

export function bindSystemClockHost(host: SystemClockHost): () => void {
  if (current) throw new Error("The system clock host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const systemClockHost = (): SystemClockHost | null => current;
