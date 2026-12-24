// Software an app stands on that is not on every computer: on Linux the real
// emulators, from the system's own repositories. The app says what is missing
// and offers it (sdk/system/optional-packages.ts); the system's package
// manager installs it. Elsewhere there is none.
import type { PackageChange, UpdateQuestion, UpdateRun } from "./system-updates.ts";

export interface OptionalPackage {
  /** What the user knows it as. */
  readonly label: string;
  /** What an app needs of it. It is there when all of these are, whoever put
   *  them there. */
  readonly files: readonly string[];
  /** The first version that will do, and the program that says which one is
   *  there. */
  readonly since?: { readonly version: string; readonly said: string };
}

/** All that can be asked for, by the packages' names. The service that
 *  installs, which runs as root, takes no other name: what is added here can
 *  be installed by any program of a user who has the password. */
export const OPTIONAL_PACKAGES = {
  // The sandbox. By 0.10 it takes open folders, by 0.11 it lays one over another.
  bubblewrap: {
    label: "Bubblewrap",
    files: ["/usr/bin/bwrap"],
    since: { version: "0.11.0", said: "/usr/bin/bwrap" },
  },
  "libretro-gambatte": {
    label: "Gambatte",
    files: ["/usr/lib/libretro/gambatte_libretro.so"],
  },
  "libretro-genesis-plus-gx": {
    label: "Genesis Plus GX",
    files: ["/usr/lib/libretro/genesis_plus_gx_libretro.so"],
  },
  "libretro-mgba": { label: "mGBA", files: ["/usr/lib/libretro/mgba_libretro.so"] },
  "libretro-nestopia": { label: "Nestopia", files: ["/usr/lib/libretro/nestopia_libretro.so"] },
  "libretro-snes9x": { label: "Snes9x", files: ["/usr/lib/libretro/snes9x_libretro.so"] },
  dosbox: { label: "DOSBox", files: ["/usr/bin/dosbox"] },
  // Unpacks what old Macs packed.
  unarchiver: { label: "The Unarchiver", files: ["/usr/bin/unar"] },
  // The screen reader and a voice for it.
  orca: { label: "Orca", files: ["/usr/bin/orca"] },
  "espeak-ng": { label: "eSpeak NG", files: ["/usr/bin/espeak-ng"] },
  scummvm: { label: "ScummVM", files: ["/usr/bin/scummvm"] },
  // Intel and AMD have it in their distribution's repositories, ARM in Yore's.
  wine: { label: "Wine", files: ["/usr/bin/wine"] },
  "wine-gecko": { label: "Wine’s web pages", files: ["/usr/share/wine/gecko"] },
  "wine-mono": { label: "Wine’s .NET", files: ["/usr/share/wine/mono"] },
  "yore-champagne": { label: "Champagne", files: ["/usr/lib/yore/champagne/champagne"] },
  "yore-executor": { label: "Executor", files: ["/usr/lib/yore/executor/executor"] },
  "yore-pumpkin": { label: "PumpkinOS", files: ["/usr/lib/yore/pumpkin/pumpkin"] },
  "yore-wine": { label: "Wine", files: ["/usr/bin/wine"] },
  "yore-wine-fex": {
    label: "Wine’s Intel translator",
    files: ["/usr/lib/wine/aarch64-windows/libwow64fex.dll"],
  },
} as const satisfies Readonly<Record<string, OptionalPackage>>;

export type OptionalPackageName = keyof typeof OPTIONAL_PACKAGES;

export function isOptionalPackage(name: string): name is OptionalPackageName {
  return Object.hasOwn(OPTIONAL_PACKAGES, name);
}

/** What installing would take. */
export type PackagePlan =
  | {
      readonly state: "ready";
      /** They, and what they need. */
      readonly packages: readonly PackageChange[];
    }
  /** The computer has to be brought up to date with it: it would else have
   *  parts that do not fit each other. */
  | { readonly state: "with-update" }
  /** The repositories of this computer do not have these. */
  | { readonly state: "unavailable"; readonly names: readonly OptionalPackageName[] }
  /** Nothing here can install them. */
  | { readonly state: "by-hand" };

/** How it ended. "outdated": the servers have newer packages than this
 *  computer knows of, so it goes only with an update; nothing was changed. */
export type PackageInstallEnd = "done" | "cancelled" | "outdated";

export interface PackageInstallOptions {
  /** How far it is. */
  readonly progress: (run: UpdateRun) => void;
  /** Answers what the package manager asks and the plan did not say; null
   *  stops it. */
  readonly answer: (
    question: UpdateQuestion,
    packages: readonly string[],
  ) => Promise<string | null>;
  /** Stops it, as long as nothing was changed. */
  readonly signal?: AbortSignal;
}

export interface OptionalPackagesHost {
  /** Those of `names` that are not here, or too old. Looked up each time. */
  missing(names: readonly OptionalPackageName[]): OptionalPackageName[];
  /** Whether it is here, and too old. */
  isOld(name: OptionalPackageName): boolean;
  plan(names: readonly OptionalPackageName[]): Promise<PackagePlan>;
  /** Installs them as `plan` says: the user has agreed to that. Rejects with
   *  why it could not be done. */
  install(
    names: readonly OptionalPackageName[],
    plan: PackagePlan,
    options: PackageInstallOptions,
  ): Promise<PackageInstallEnd>;
}

let current: OptionalPackagesHost | null = null;

export function bindOptionalPackagesHost(host: OptionalPackagesHost): () => void {
  if (current) throw new Error("Optional packages are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** Null where an app brings all it needs. */
export function optionalPackagesHost(): OptionalPackagesHost | null {
  return current;
}
