// The computer's removable volumes: a USB stick's, a disc's, a disc image's.
// Bound where Yore runs on real files whose drives something mounts for it
// (Linux's UDisks2). Elsewhere there is none, and a disc image is a volume of
// Yore's own (iso-mount.ts).

export interface MountedDrive {
  /** The folder its files are in. */
  readonly path: string;
  /** Its name. */
  readonly label: string;
  readonly readOnly: boolean;
}

export interface DriveHost {
  /** Those mounted now. */
  mounted(): readonly MountedDrive[];
  /** Hears `mounted()` change, with the folders that came and went. */
  subscribe(listener: (came: readonly string[], went: readonly string[]) => void): () => void;
  /** Mounts a disc image; resolves with its folder. */
  mountImage(file: string): Promise<string>;
  /** Unmounts what is at `path` and lets the drive go; rejects with why not. */
  eject(path: string): Promise<void>;
}

let current: DriveHost | null = null;

export function bindDriveHost(host: DriveHost): () => void {
  if (current) throw new Error("The drives are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function driveHost(): DriveHost | null {
  return current;
}

type Asked = (folder: string) => Promise<void>;
interface Holder {
  readonly letGo: Asked;
  readonly takeBack: Asked | undefined;
}
const holders = new Set<Holder>();
/** One drive after another, and each as it was said. */
let asked: Promise<void> = Promise.resolve();

/** Asks `letGo` to close what it holds open under a folder whose drive is about
 *  to be ejected, all but what somebody still uses, and `takeBack` to open it
 *  again when the drive stays; returns their stop. */
export function onDriveLeaving(letGo: Asked, takeBack?: Asked): () => void {
  const holder = { letGo, takeBack };
  holders.add(holder);
  return () => {
    holders.delete(holder);
  };
}

function ask(folder: string, which: keyof Holder): Promise<void> {
  asked = asked.then(async () => {
    for (const holder of [...holders])
      await holder[which]?.(folder).catch((error: unknown) => {
        console.warn(`[drives] ${folder} (${which}):`, String(error));
      });
  });
  return asked;
}

/** The drive at `folder` is about to be ejected: once this resolves, whoever
 *  holds its files here has been asked to let them go. */
export const driveLeaving = (folder: string): Promise<void> => ask(folder, "letGo");

/** The drive at `folder` was not ejected after all. */
export const driveStays = (folder: string): Promise<void> => ask(folder, "takeBack");
