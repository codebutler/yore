// Phone layout policy and the host capability that observes touch input.
// Browser media queries, storage, document classes, and zoom guards live in
// browser-mobile-host.ts; native hosts may leave this capability unbound.

/** Largest short screen edge (CSS px) still treated as a phone. */
export const PHONE_MAX_SHORT_EDGE = 600;

/** A tablet has touch input but enough room for the desktop shell. */
export function isPhoneClass(coarsePointer: boolean, screenShortEdge: number): boolean {
  if (!coarsePointer) return false;
  if (!(screenShortEdge > 0)) return true;
  return screenShortEdge <= PHONE_MAX_SHORT_EDGE;
}

export interface MobileHost {
  initializeShell(): boolean;
  coarsePointer(): boolean;
}

let current: MobileHost | null = null;

export function bindMobileHost(host: MobileHost): () => void {
  if (current) throw new Error("Mobile host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

/** The selected host decides its phone layout once. */
export function initializeMobileShell(): boolean {
  return current?.initializeShell() ?? false;
}

/** Touch capability includes tablets that retain the desktop layout. */
export function coarsePointer(): boolean {
  return current?.coarsePointer() ?? false;
}
