// What the user answered to the portal's own questions about other programs,
// which the portal remembers, where a host has one (Linux).

export interface PortalPermission {
  /** What the portal knows the program by; "" for all it knows no name of. */
  readonly app: string;
  /** The program's name. */
  readonly name: string;
  /** What it may do, or may not. */
  readonly what: "picture" | "camera";
  readonly value: "always" | "never";
}

export interface PortalPermissionsHost {
  /** Every answer that is kept. */
  list(): Promise<PortalPermission[]>;
  /** `ask` forgets it: the program's next try is asked about again. */
  set(of: Pick<PortalPermission, "app" | "what">, value: "always" | "never" | "ask"): Promise<void>;
}

let current: PortalPermissionsHost | null = null;

export function bindPortalPermissionsHost(host: PortalPermissionsHost): () => void {
  if (current) throw new Error("The portal's permissions are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function portalPermissionsHost(): PortalPermissionsHost | null {
  return current;
}
