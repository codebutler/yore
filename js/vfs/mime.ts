// Extension → MIME lookup shared by the read-only/host volume backends
// (iso-fs, host-fs), whose entries have no stored record to carry a
// mime — the filename is all we have. Pure leaf module, bun-safe.

const MIME_BY_EXT: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mid: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
};

export function mimeForName(name: string) {
  const dot = (name || "").lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

// Coarse glyph class for a mime — same families external-drop assigns
// at import time. Returns null when nothing specific applies so callers
// can fall back to the registry's type→icon default.
export function iconForMime(mime: string) {
  if (!mime) return null;
  if (mime.startsWith("image/")) return "px-image";
  if (mime.startsWith("audio/")) return "px-volume-1";
  if (mime.startsWith("video/")) return "px-video";
  if (mime.startsWith("text/") || mime === "application/json" || mime === "application/pdf") {
    return "px-file-text";
  }
  return null;
}
