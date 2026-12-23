// The battery of the computer Yore runs on, where a host reads it (Linux).

export interface Battery {
  /** 0 to 100. */
  readonly level: number;
  readonly charging: boolean;
  /** Minutes until it is empty, or full; null while that is not known. */
  readonly minutes: number | null;
}

export interface BatteryHost {
  /** Hears the battery now and at each change; null on a computer without. */
  follow(changed: (battery: Battery | null) => void): () => void;
}

let current: BatteryHost | null = null;

export function bindBatteryHost(host: BatteryHost): () => void {
  if (current) throw new Error("The battery host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function batteryHost(): BatteryHost | null {
  return current;
}
