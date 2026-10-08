// The full-screen ambience overlay (Cyber FX scanlines + sweep), as a host
// capability. The DOM renderer realizes it (renderer/dom/screen-ambience.ts);
// a host that binds nothing does not have it, and says so through
// `screenAmbienceAvailable()` rather than reaching for the document.

export interface ScreenAmbience {
  readonly scanlines: boolean;
  readonly sweep: boolean;
}

export interface ScreenAmbienceHost {
  set(ambience: ScreenAmbience): void;
}

let host: ScreenAmbienceHost | null = null;

/** Bind this host's overlay; the returned function unbinds it. */
export function bindScreenAmbience(next: ScreenAmbienceHost): () => void {
  if (host) throw new Error("Screen ambience is already bound");
  host = next;
  return () => {
    if (host === next) host = null;
  };
}

/** Whether this host draws the ambience overlay. */
export function screenAmbienceAvailable(): boolean {
  return host !== null;
}

/** Show or clear the overlay. Throws on a host without one. */
export function setScreenAmbience(ambience: ScreenAmbience): void {
  if (!host) throw new Error("Screen ambience is not available on this host");
  host.set(ambience);
}
