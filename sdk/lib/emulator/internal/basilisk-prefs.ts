// basilisk-prefs.ts — generate a Basilisk II prefs file for worker boot.
// Pure leaf; bun-testable. Seeded from Infinite Mac's BasiliskIIPrefs.txt.

export interface BasiliskPrefsOpts {
  romPath?: string;
  /** Boot / writable HD path (default `/disk0`). */
  diskPath?: string;
  /** Extra read-only disks (e.g. Infinite HD library stub). Each is declared
   *  write-protected (`disk *<path>`): the worker refuses their writes, and a
   *  disk the guest believes writable answers each refused write with
   *  writErr. System 7's File Sharing builds a database on every writable
   *  volume when it starts, and that error stopped it ("File sharing could
   *  not be enabled"). Declared locked (disk.cpp answers its writes
   *  with wPrErr before asking the worker), the volume mounts with the lock
   *  the Finder shows and File Sharing starts. */
  extraDisks?: string[];
  /** Removable CD-ROM path opened at boot (empty media until insertCd). */
  cdromPath?: string;
  screenW?: number;
  screenH?: number;
  /** Guest RAM in bytes (Basilisk `ramsize`). */
  ramsize?: number;
  /** When true, disable the JS audio path. Default false (audio on). */
  nosound?: boolean;
  /** When true, don't install the CD-ROM driver. Default false. */
  nocdrom?: boolean;
}

/** Build the prefs text Basilisk reads via `--config prefs`. */
export function buildBasiliskPrefs(opts: BasiliskPrefsOpts = {}): string {
  const rom = opts.romPath ?? "/rom";
  const disk = opts.diskPath ?? "/disk0";
  const extras = opts.extraDisks ?? [];
  const cdrom = opts.cdromPath ?? "/cdrom0";
  const w = opts.screenW ?? 640;
  const h = opts.screenH ?? 480;
  const ram = opts.ramsize ?? 16 * 1024 * 1024;
  const nosound = opts.nosound === true;
  const nocdrom = opts.nocdrom === true;
  return [
    `rom ${rom}`,
    `disk ${disk}`,
    ...extras.map((p) => `disk *${p}`),
    ...(nocdrom ? [] : [`cdrom ${cdrom}`]),
    `screen win/${String(w)}/${String(h)}`,
    `ramsize ${String(ram)}`,
    "extfs /Shared/",
    "ether js",
    "bootdrive 0",
    "bootdriver 0",
    "frameskip 0",
    "fpu true",
    `nocdrom ${String(nocdrom)}`,
    `nosound ${String(nosound)}`,
    "noclipconversion false",
    "nogui true",
    "jit false",
    "jitfpu false",
    "jitdebug false",
    "jitcachesize 8192",
    "jitlazyflush true",
    "jitinline true",
    "keyboardtype 5",
    "keycodes false",
    "mousewheelmode 1",
    "mousewheellines 3",
    "idlewait true",
    "",
  ].join("\n");
}
