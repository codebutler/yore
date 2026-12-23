// The types a URL of an archive's file may have. A blob URL belongs to the
// desktop's own origin, so a page or an SVG opened at one would run its scripts
// as the desktop. Only types that cannot carry a script are here: never add
// SVG, HTML, XML or PDF. Pure.

const PASSIVE_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["avif", "image/avif"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["oga", "audio/ogg"],
  ["flac", "audio/flac"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["ogv", "video/ogg"],
]);

/** The picture, sound or video type of a file named `name`, or null for any other. */
export function passiveMediaType(name: string): string | null {
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  return PASSIVE_TYPES.get(ext) ?? null;
}
