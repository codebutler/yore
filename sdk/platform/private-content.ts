// What a program shows that nobody else is to see: a password being typed, or
// one that is shown. Whoever looks at the desktop from another computer is kept
// from it for as long. Unbound, nobody looks.

export interface PrivateContentHost {
  /** Keeps others from the desktop until released. `cancel` has it end some
   *  other way than by the user; without one, only the user ends it. */
  keep(cancel?: () => void): () => void;
}

let current: PrivateContentHost | null = null;

export function bindPrivateContentHost(host: PrivateContentHost): () => void {
  if (current) throw new Error("The private content host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const keepContentPrivate = (cancel?: () => void): (() => void) =>
  current?.keep(cancel) ?? (() => {});
