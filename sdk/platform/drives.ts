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
  /** Closes what it holds open there, all but what somebody still uses. */
  readonly letGo: Asked;
  /** The drive stays after all: opens that again. */
  readonly takeBack?: Asked;
  /** The drive is gone: another may be there next. */
  readonly forget?: Asked;
}
const holders = new Set<Holder>();
/** One drive after another, and each as it was said. */
let asked: Promise<void> = Promise.resolve();
/** How long one of them may take: a drive that answers no more must not keep
 *  the next from being ejected. */
const ANSWER_MS = 3000;

/** Asks `holder` before a drive is ejected, and says how that went; returns its
 *  stop. */
export function onDriveLeaving(holder: Holder): () => void {
  holders.add(holder);
  return () => {
    holders.delete(holder);
  };
}

async function askOne(asks: Asked, folder: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("no answer"));
    }, ANSWER_MS);
  });
  try {
    await Promise.race([asks(folder), late]);
  } finally {
    clearTimeout(timer);
  }
}

function ask(folder: string, which: keyof Holder): Promise<void> {
  asked = asked.then(async () => {
    const now = [...holders];
    for (const holder of now) {
      const asks = holder[which];
      if (!asks) continue;
      await askOne(asks, folder).catch((error: unknown) => {
        console.warn(`[drives] ${folder} (${which}):`, String(error));
      });
    }
  });
  return asked;
}

/** The drive at `folder` is about to be ejected: once this resolves, whoever
 *  holds its files here has been asked to let them go. */
export const driveLeaving = (folder: string): Promise<void> => ask(folder, "letGo");

/** The drive at `folder` was not ejected after all. */
export const driveStays = (folder: string): Promise<void> => ask(folder, "takeBack");

/** The drive at `folder` was ejected. */
export const driveGone = (folder: string): Promise<void> => ask(folder, "forget");
