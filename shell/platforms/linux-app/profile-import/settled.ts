// Where a path really leads. A name says little: a folder on the way may be a
// link of the user's to somewhere else, and one of their named folders may be
// the home folder itself. So what is placed is judged by the place it would
// end up in.
import type { RealFileOperations } from "../../../../sdk/platform/real-files.ts";
import { SPREADS, type Place, type RealPlaces } from "./places.ts";

type Files = Pick<RealFileOperations, "realPath">;

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isIn = (path: string, folder: string) =>
  path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** `path` with every link of it followed, those of its folders that are not
 *  there yet as they are; null where one leads nowhere. */
async function resolved(files: Files, path: string): Promise<string | null> {
  if (!files.realPath) return path;
  const missing: string[] = [];
  for (let at = path; ; at = folderOf(at)) {
    let real: string | null;
    try {
      real = await files.realPath(at);
    } catch {
      return null;
    }
    if (real !== null) return [real === "/" ? "" : real, ...missing].join("/");
    if (at === "/") return path;
    missing.unshift(nameOf(at));
  }
}

/** Whether anything from `folder` down to `path` is hidden. */
const isHidden = (path: string, folder: string) =>
  path
    .slice(folder.length)
    .split("/")
    .some((name) => name.startsWith("."));

/** The places as they are on this computer: a named folder that is the home
 *  folder, holds it, or is a hidden one, is none. */
export async function realPlaces(files: Files, places: RealPlaces): Promise<RealPlaces> {
  const home = (await resolved(files, places.home)) ?? places.home;
  const own = async (folder: string) => {
    const real = await resolved(files, folder);
    if (real === null || real === home || isIn(home, real)) return null;
    return isIn(real, home) && isHidden(real, home) ? null : folder;
  };
  const folders = await Promise.all(
    Object.entries(places.folders).map(
      async ([name, folder]) => [name, folder && (await own(folder))] as const,
    ),
  );
  const beside = (await own(folderOf(places.beside)))
    ? places.beside
    : `${places.home}/${nameOf(places.beside)}`;
  return { ...places, folders: Object.fromEntries(folders), beside };
}

/** Whether something put at `place` ends up where it seems to. */
export type Settles = (
  place: Extract<Place, { readonly kind: "document" | "app" }>,
) => Promise<boolean>;

/** `own`: the archive is proven to be the user's. */
export async function settling(files: Files, places: RealPlaces, own: boolean): Promise<Settles> {
  const home = (await resolved(files, places.home)) ?? places.home;
  const named: string[] = [];
  const spreads: string[] = [];
  for (const [name, folder] of Object.entries(places.folders)) {
    const real = folder && (await resolved(files, folder));
    if (!real) continue;
    named.push(real);
    if (SPREADS[name] === "synced" || (SPREADS[name] && !own)) spreads.push(real);
  }
  /** By folder: many files are in one. */
  const known = new Map<string, Promise<boolean>>();
  return (place) => {
    const folder = folderOf(place.path);
    let answer = known.get(folder);
    if (!answer) {
      answer = resolved(files, folder).then(async (real) => {
        if (real === null) return false;
        if (place.kind === "app") {
          // Nothing but Yore makes folders there: a link is no app's own.
          const data = await resolved(files, folderOf(places.appData(place.app)));
          const own = `${data ?? ""}/${place.app}`;
          return data !== null && (real === own || isIn(real, own)) && !isHidden(real, own);
        }
        if (spreads.some((one) => real === one || isIn(real, one))) return false;
        if (real === home) return own;
        if (isIn(real, home)) return !isHidden(real, home);
        // Another drive, which the user made a folder of theirs.
        return named.some(
          (one) => !isIn(one, home) && (real === one || isIn(real, one)) && !isHidden(real, one),
        );
      });
      known.set(folder, answer);
    }
    return answer;
  };
}
