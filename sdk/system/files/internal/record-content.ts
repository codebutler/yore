// The bytes a file record's content stands for, for backends that store
// plain bytes (a host directory, the real filesystem): the record's `blob`,
// or its `body` — a data URL decoded, or text as UTF-8. Pure leaf module.

/** The content fields of a record being written. */
export interface ContentRecord {
  blob?: Blob;
  body?: string;
  mime?: string;
}

export function contentBlob(record: ContentRecord): Blob {
  if (record.blob instanceof Blob) return record.blob;
  const body = record.body;
  if (typeof body !== "string") return new Blob([], { type: record.mime || "" });
  if (body.startsWith("data:")) {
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
