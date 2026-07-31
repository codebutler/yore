// Packaged BoxedWine demos — app zips vendored next to the emulator
// (vendor/boxedwine/). Fast path that skips VFS install; any other PE is
// zip-on-the-fly via app-zip.ts.

export interface BoxedPackage {
  /** Zip basename under vendor/boxedwine/. */
  appZip: string;
  /** Exe name inside the zip / working directory. */
  program: string;
  /** Guest resolution. */
  resolution?: string;
  label: string;
}

/** demo catalog id → BoxedWine package (when present). */
export const BOXED_PACKAGES: Record<string, BoxedPackage> = {
  ski32: {
    appZip: "ski32.zip",
    program: "ski32.exe",
    resolution: "800x600",
    label: "SkiFree",
  },
  /** PuTTY 0.60 — TCP acceptance demo (shell-server via hostConnect). */
  putty: {
    appZip: "putty.zip",
    program: "putty.exe",
    resolution: "800x600",
    label: "PuTTY",
  },
  /** mIRC 6.35 — IRC client (Buzz proxy at irc.buzz.internal:6667). */
  mirc: {
    appZip: "mirc.zip",
    program: "mirc.exe",
    resolution: "800x600",
    label: "mIRC",
  },
};

export function boxedPackageForDemo(demoId: string): BoxedPackage | null {
  return BOXED_PACKAGES[demoId] ?? null;
}
