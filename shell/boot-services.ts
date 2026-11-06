/** A cleanup owned at its place in the shared desktop boot sequence. */
export type BootCleanup = () => void | Promise<void>;
export type OwnBootCleanup = (cleanup: BootCleanup) => void;

/** Optional desktop services join the existing boot phases. Their shutdown
 * starts synchronously, before UI cleanup, and is awaited before host release. */
export interface DesktopBootService {
  afterShellMounted?(own: OwnBootCleanup): void;
  beforeStartupItems?(own: OwnBootCleanup): void;
  beginShutdown?(): void | Promise<void>;
}

/** Each desktop gets fresh service lifetime state. */
export type DesktopBootServices = readonly (() => DesktopBootService)[];
