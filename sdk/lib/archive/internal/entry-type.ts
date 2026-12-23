// What kind of file an archive entry is, for people: a pixel icon's name and a
// type name, from its extension or its classic Mac type. Pure.

/** Whether `code` is a real classic Mac type or creator. StuffIt stores "unset"
 *  as NULs (which arrive as "") or the Finder placeholder "????". */
export function isRealOsType(code: string | undefined): code is string {
  return !!code && code !== "????" && code.trim() !== "";
}

// The extension, lower-cased and without its dot, or "".
function extOf(name: string): string {
  const m = /\.([^.]+)$/.exec(name);
  return m?.[1]?.toLowerCase() ?? "";
}

// Category → the pixel icon's name.
type Category = "image" | "text" | "audio" | "video" | "app" | "archive" | "pdf" | "file";
const CATEGORY_ICON: Record<Category, string> = {
  image: "image",
  text: "file-text",
  audio: "music",
  video: "video",
  app: "apple",
  archive: "archive",
  pdf: "file",
  file: "file",
};
// A human label for a Mac-typed file we recognized by category rather than
// extension (classic Mac files often have no extension at all).
const CATEGORY_MAC_LABEL: Record<Category, string> = {
  image: "Picture",
  text: "Text",
  audio: "Sound",
  video: "Movie",
  app: "Application",
  archive: "Archive",
  pdf: "PDF",
  file: "File",
};

// Filename extension → category. Not exhaustive; anything unlisted falls back
// to a generic file glyph (still labelled "<EXT> File" from the extension).
const EXT_CATEGORY = new Map<string, Category>();
const addExts = (cat: Category, exts: string[]) => {
  for (const ext of exts) EXT_CATEGORY.set(ext, cat);
};
addExts("image", [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "webp",
  "ico",
  "avif",
  "svg",
  "heic",
  "pict",
  "pct",
  "pntg",
  "psd",
  "tga",
  "icns",
]);
addExts("text", [
  "txt",
  "text",
  "md",
  "markdown",
  "rtf",
  "nfo",
  "log",
  "csv",
  "tsv",
  "json",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "ts",
  "yml",
  "yaml",
  "ini",
  "cfg",
  "conf",
  "toml",
  "sh",
  "py",
  "rb",
  "c",
  "h",
  "cpp",
  "java",
  "sql",
  "rs",
  "go",
]);
addExts("audio", ["mp3", "wav", "aif", "aiff", "aifc", "ogg", "oga", "flac", "m4a", "aac"]);
addExts("video", ["mp4", "webm", "mov", "m4v", "ogv", "avi", "mpg", "mpeg"]);
addExts("archive", ["zip", "sit", "sitx", "rar", "7z", "gz", "tar", "tgz", "bz2", "hqx", "cpt"]);
addExts("pdf", ["pdf"]);

// Classic-Mac OSType → category (the fallback when a StuffIt entry has no
// useful extension — "Test Text" (TEXT), "Photo" (PICT/JPEG), an app (APPL)).
// OSTypes are exactly 4 chars, trailing spaces included ("MP3 ", "RTF ").
const OSTYPE_CATEGORY = new Map<string, Category>();
const addTypes = (cat: Category, types: string[]) => {
  for (const type of types) OSTYPE_CATEGORY.set(type, cat);
};
addTypes("image", ["PICT", "JPEG", "GIFf", "PNGf", "TIFF", "8BPS", "qtif", "BMPf", "PNTG", "icns"]);
addTypes("text", ["TEXT", "ttro", "utxt", "RTF ", "sEXT"]);
addTypes("audio", ["AIFF", "AIFC", "WAVE", "Sd2f", "ULAW", "MP3 ", "M4A ", "Mp3 "]);
addTypes("video", ["MooV", "MPEG", "M4V ", "AVI "]);
addTypes("app", ["APPL"]);
addTypes("pdf", ["PDF ", "PDF\0"]);

/** An entry's glyph and type name. The extension decides ("JPG File"); a file
 *  without one goes by its classic Mac type, since old Mac files often have no
 *  extension. A real Mac type nothing here knows is shown as it is. */
export function entryType(name: string, macType?: string): { glyph: string; typeName: string } {
  const ext = extOf(name);
  if (ext)
    return {
      glyph: CATEGORY_ICON[EXT_CATEGORY.get(ext) ?? "file"],
      typeName: `${ext.toUpperCase()} File`,
    };
  if (isRealOsType(macType)) {
    const cat = OSTYPE_CATEGORY.get(macType);
    return cat
      ? { glyph: CATEGORY_ICON[cat], typeName: CATEGORY_MAC_LABEL[cat] }
      : { glyph: "file", typeName: macType.trim() };
  }
  return { glyph: "file", typeName: "File" };
}
