// The name of the computer Yore runs on, where that is the system's own (a
// Linux desktop). Unbound, Yore makes a name up and keeps it itself.

export interface ComputerNameHost {
  read(): string;
  /** Renames the computer; resolves with the name it took. */
  write(name: string): Promise<string>;
}

let current: ComputerNameHost | null = null;

export function bindComputerNameHost(host: ComputerNameHost): () => void {
  if (current) throw new Error("The computer's name is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function computerNameHost(): ComputerNameHost | null {
  return current;
}
