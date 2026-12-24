// While a program asks for a permission, its desktop is told: it keeps what
// another program or another computer sends from answering. Unbound, the
// desktop is this same program, or lets nobody else use it.

export interface PermissionQuestionHost {
  /** Resolves once the desktop knows; what it gives says that it is over. */
  asking(): Promise<() => void>;
}

let current: PermissionQuestionHost | null = null;

export function bindPermissionQuestionHost(host: PermissionQuestionHost): () => void {
  if (current) throw new Error("The permission question host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const askingPermission = (): Promise<() => void> | null => current?.asking() ?? null;
