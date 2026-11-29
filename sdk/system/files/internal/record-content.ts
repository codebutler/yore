// The bytes a file record's content stands for, for backends that store
// plain bytes (a host directory, the real filesystem): the record's `blob`,
// or its `body` — an image's data URL decoded, anything else as UTF-8 text.
// Pure leaf module.
import { mimeForName } from "./mime.ts";

/** The content fields of a record being written. */
export interface ContentRecord {
  blob?: Blob;
  body?: string;
  mime?: string;
  /** The record's type: an `image` body may be a data URL. */
  type?: string;
  /** The name of the file being written: an image name's body may be a data URL. */
  name?: string;
}

/** Whether `record`'s body is an image's data URL rather than text. Only an
 *  image record, or a write to a file named as an image, is: a note (or a
 *  YAML file) that happens to begin with `data:` is its text. */
function holdsDataUrl(record: ContentRecord): boolean {
  if (record.type === "image") return true;
  return typeof record.name === "string" && mimeForName(record.name).startsWith("image/");
}

export function contentBlob(record: ContentRecord): Blob {
  if (record.blob instanceof Blob) return record.blob;
  const body = record.body;
  if (typeof body !== "string") return new Blob([], { type: record.mime || "" });
  if (body.startsWith("data:") && holdsDataUrl(record)) {
    const comma = body.indexOf(",");
    if (comma < 0) return new Blob([]);
    const header = body.slice(5, comma);
    const payload = body.slice(comma + 1);
    const semi = header.lastIndexOf(";");
    const isB64 = semi >= 0 && header.slice(semi + 1) === "base64";
    const mime = (isB64 ? header.slice(0, semi) : header) || "application/octet-stream";
    if (isB64) {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  return new Blob([body], { type: record.mime || "text/plain" });
}
