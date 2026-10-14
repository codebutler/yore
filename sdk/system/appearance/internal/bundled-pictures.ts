// The desktop pictures that ship with the system: NASA photographs from the
// years this desktop's timeline branched, all in the public domain. The
// files are committed under img/wallpapers/ (sources and credits in its
// SOURCES.md) and appear read-only at /System/Pictures.

import type { FileEntry } from "../../files/internal/entries.ts";

/** One picture that ships with the system. */
export interface BundledPicture {
  /** Its file name under /System/Pictures. */
  readonly name: string;
  /** Where its bytes are served from (relative to the site root). */
  readonly file: string;
  /** Its size in bytes. */
  readonly size: number;
  /** Who made it, and when. */
  readonly credit: string;
}

export const PICTURES_FOLDER = "/System/Pictures";

export const BUNDLED_PICTURES: readonly BundledPicture[] = [
  {
    name: "Columbia on the Pad.webp",
    file: "img/wallpapers/columbia-on-the-pad.webp",
    size: 242450,
    credit: "NASA, 1981 — Columbia on Pad 39A before STS-1",
  },
  {
    name: "Untethered.webp",
    file: "img/wallpapers/untethered.webp",
    size: 151236,
    credit: "NASA, 1984 — Bruce McCandless II flying the MMU, STS-41-B",
  },
  {
    name: "Challenger over Clouds.webp",
    file: "img/wallpapers/challenger-over-clouds.webp",
    size: 425180,
    credit: "NASA, 1983 — Challenger seen from SPAS-01, STS-7",
  },
  {
    name: "Neptune.webp",
    file: "img/wallpapers/neptune.webp",
    size: 74536,
    credit: "NASA/JPL, 1989 — Neptune from Voyager 2",
  },
  {
    name: "Pillars of Creation.webp",
    file: "img/wallpapers/pillars-of-creation.webp",
    size: 138892,
    credit: "NASA, J. Hester and P. Scowen, 1995 — the Eagle Nebula from Hubble",
  },
  {
    name: "Sojourner.webp",
    file: "img/wallpapers/sojourner.webp",
    size: 117256,
    credit: "NASA/JPL, 1997 — Sojourner on Mars, Mars Pathfinder",
  },
];

/** The /System/Pictures path of a bundled picture. */
export function bundledPicturePath(picture: BundledPicture): string {
  return `${PICTURES_FOLDER}/${picture.name}`;
}

/** The read-only file entries /System/Pictures lists. */
export function bundledPictureEntries(): FileEntry[] {
  return BUNDLED_PICTURES.map((picture) => ({
    type: "file",
    name: picture.name,
    path: bundledPicturePath(picture),
    file: picture.file,
    mime: "image/webp",
    kind: "image",
    size: picture.size,
    icon: { base: "px-image" },
  }));
}
