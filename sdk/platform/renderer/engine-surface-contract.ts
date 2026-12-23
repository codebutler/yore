// The values an EngineSurface and its engine sessions exchange
// (sdk/gui/internal/engine-sessions.ts).

/** A registered engine session's identity. The composition root owns registrations. */
export type EngineSurfaceKind = string;

/** A file supplied to an engine at launch. */
export interface EngineFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * Where an engine's page is: a YoreNet site (`yore`), a desktop file (`file`),
 * the web (`http`), something else, shown as it is (`other`: about:, blob:),
 * or a place the engine cannot name yet (`unknown`).
 *
 * @wren-value
 */
export type EngineSurfaceLocation =
  | {
      /** What kind of place it is: "yore", "file", "http", "other" or "unknown". */
      readonly kind: "yore";
      /** The address as the desktop writes it. */
      readonly url: string;
      /** A YoreNet site's name. */
      readonly hostname: string;
      /** The path within the site, or the desktop file's path. */
      readonly path: string;
      /** A YoreNet site's owner. */
      readonly pubkey: string;
    }
  | { readonly kind: "file"; readonly url: string; readonly path: string }
  | { readonly kind: "http"; readonly url: string }
  | { readonly kind: "other"; readonly url: string }
  | { readonly kind: "unknown"; readonly url: string };

/** How the engine got to a location: the same page, a redirect, a navigation, or the address it was given. */
export type EngineSurfaceLocationChange = "same" | "redirect" | "navigate" | "seed";

/** Launch values interpreted by the registered engine session. */
export interface EngineSurfaceLoad {
  readonly url: string;
  /** The page another surface's page opened (`onNewWindow`), to show here
   *  instead of loading the address again. */
  readonly opened?: number;
  readonly pubkey?: string | null;
  readonly zone?: string;
  readonly arguments?: readonly string[];
  /** When provided, use these files in place of bundled content. */
  readonly files?: readonly EngineFile[];
}
