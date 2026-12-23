// What programs have told the user since they logged in, where the desktop is
// another program (the Linux desktop) which keeps it.

export interface Notice {
  readonly id: number;
  /** The program, as its settings are kept: its desktop entry, or its name. */
  readonly program: string;
  readonly programName: string;
  readonly title: string;
  readonly text: string;
  /** When, in milliseconds since 1970. */
  readonly at: number;
  /** Whether it was shown then; false: Do Not Disturb, or the program's
   *  notifications are off. */
  readonly shown: boolean;
}

export interface NoticesHost {
  /** The newest first. */
  read(): Promise<readonly Notice[]>;
  clear(): Promise<void>;
  subscribe(changed: () => void): () => void;
}

let current: NoticesHost | null = null;

export function bindNoticesHost(host: NoticesHost): () => void {
  if (current) throw new Error("The notices host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function noticesHost(): NoticesHost | null {
  return current;
}
