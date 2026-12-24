// Which folders hold more than one program: too wide to be given to a program
// because it lies in one. Every engine's programs and documents are asked about
// here, and it goes by what is really there, not by names: a link to a folder is
// that folder, and the top of a drive is one before the drives were listed.
import { accessSync, constants, readdirSync, realpathSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isBelow, mayHoldPrograms } from "../../../hidden-links.ts";

/** Where the user's things are. */
export interface UserPlaces {
  readonly home: string;
  /** The user's folders by their names: documents, downloads, … */
  readonly named: readonly string[];
  /** Yore's own folders. */
  readonly library: readonly string[];
  /** The session's sockets. Null outside a session. */
  readonly runtime: string | null;
}

/** Whether `path` is `folder` or in it. */
const isIn = (folder: string, path: string) =>
  path === folder || path.startsWith(folder === "/" ? folder : `${folder}/`);

const realOf = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/** A private place, by where it really is. */
interface PrivatePlace {
  readonly path: string;
  /** A folder below it may be a program's own. */
  readonly holds: boolean;
}

/** `privatePlaces`, with what may be in them. */
function placesOf({
  home: spelled,
  library,
  runtime,
}: Pick<UserPlaces, "home" | "library" | "runtime">): PrivatePlace[] {
  const home = realpathSync(spelled);
  const hidden = readdirSync(home)
    .filter((name) => name.startsWith("."))
    .flatMap((name) => {
      const path = realOf(join(home, name));
      // A link to all of the home folder hides itself and no more.
      if (path === null || isIn(path, home) || (runtime !== null && isIn(path, runtime))) return [];
      return isIn(home, path) || statSync(path).uid === process.getuid?.()
        ? [{ path, holds: mayHoldPrograms(name, path, home) }]
        : [];
    });
  return [...library.map((path) => ({ path: realOf(path) ?? path, holds: false })), ...hidden];
}

/** What no program that is given the user's documents sees, by where it really
 *  is: Yore's folders (`library`), and the hidden files of the home folder with
 *  what they are links to. What stays is a place of the system's behind one,
 *  which everybody may read, and the session's sockets (`runtime`), which are
 *  given to none. */
export function privatePlaces(places: Pick<UserPlaces, "home" | "library" | "runtime">): string[] {
  return [...new Set(placesOf(places).map(({ path }) => path))];
}

/** What a disc can be written as: ISO 9660, UDF, and HFS and HFS+ for a Mac's. */
const DISC_FORMATS = new Set([0x9660, 0x15013346, 0x4244, 0x482b]);

/** The most a DVD holds, in bytes. */
const MOST_ON_DISC = 9e9;

/** Whether what is mounted at `path` is a disc. A stick in one of its formats
 *  can be written, but for a Mac's drive that keeps a journal: Linux only reads
 *  that, and it is larger. */
function isDisc(path: string): boolean {
  const { type, bsize, blocks } = statfsSync(path);
  if (!DISC_FORMATS.has(type) || bsize * blocks > MOST_ON_DISC) return false;
  try {
    accessSync(path, constants.W_OK);
    return false;
  } catch (error) {
    return (error as { code?: unknown }).code === "EROFS";
  }
}

/** How far `path` is below the top of what is mounted there. */
function depthOnMount(path: string): number {
  const { dev } = statSync(path);
  let depth = 0;
  for (let at = path; at !== "/" && statSync(dirname(at)).dev === dev; at = dirname(at)) depth++;
  return depth;
}

/** What the folder at `path` is besides a folder with a program in it.
 *  - `disc`: the top of a disc, which is one thing that nobody adds to.
 *  - `wide`: it holds other things, or cannot be told. The top of any other
 *    drive; the home folder, a folder for documents, or one around them; one
 *    where everybody puts things (`/tmp`); one that is private, but for those of
 *    `mayHoldPrograms`, has something private in it, or has the session's
 *    sockets; what another computer shares, whole.
 *  Null: neither. */
export function folderKind(path: string, places: UserPlaces): "disc" | "wide" | null {
  try {
    const real = realpathSync(path);
    const about = statSync(real);
    // On another device than the folder around it: something is mounted here.
    if (real === "/" || about.dev !== statSync(dirname(real)).dev)
      return isDisc(real) ? "disc" : "wide";
    const EVERYBODYS = constants.S_IWOTH | 0o1000;
    if ((about.mode & EVERYBODYS) === EVERYBODYS) return "wide";
    const users = [places.home, ...places.named].map((it) => realOf(it) ?? it);
    if (users.some((it) => isIn(real, it))) return "wide";
    const runtime = places.runtime === null ? null : realOf(places.runtime);
    if (runtime !== null) {
      if (isIn(real, runtime)) return "wide";
      // Other computers' folders are mounted among the sockets: what a neighbor
      // shares two below the top (`<neighbor>/<share>`), a server's nearer to it.
      if (isIn(runtime, real) && (about.dev === statSync(runtime).dev || depthOnMount(real) <= 2))
        return "wide";
    }
    const isPrivate = ({ path: it, holds }: PrivatePlace) =>
      isIn(real, it) || (isIn(it, real) && !(holds && isBelow(it, real)));
    return placesOf(places).some(isPrivate) ? "wide" : null;
  } catch {
    return "wide";
  }
}
