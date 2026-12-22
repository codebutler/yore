// The programs running on the computer Yore runs on. Only a host that can
// read them binds this (the Linux apps); in a browser Internals lists Yore's
// own apps and services instead.

export interface SystemProcess {
  readonly pid: number;
  /** Its short name, as `ps` shows it. */
  readonly name: string;
  /** What it was started with; its name where it does not say. */
  readonly command: string;
  /** Whether the user may end it. */
  readonly mine: boolean;
  /** Processor time used so far, in seconds. */
  readonly seconds: number;
  /** Memory in use, in bytes. */
  readonly memory: number;
}

export interface ProcessHost {
  list(): Promise<readonly SystemProcess[]>;
  /** Asks process `pid` to end, or with `force` ends it. */
  end(pid: number, force: boolean): void;
}

let current: ProcessHost | null = null;

export function bindProcessHost(host: ProcessHost): () => void {
  if (current) throw new Error("Processes are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** The computer's processes, or null where a host cannot see them. */
export function processHost(): ProcessHost | null {
  return current;
}
