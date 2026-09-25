// Pure payload shaping for document exports. Kept separate from dialog/VFS
// policy so binary behavior can be verified headlessly.

export interface ExportFormatMeta {
  readonly label: string;
  readonly ext: string;
  readonly mime: string;
  readonly record: string;
}

/** Shape a VFS record from a renderer capability's value result. */
export function recordFor(meta: ExportFormatMeta, content: unknown, name: string) {
  if (meta.record === "image") {
    return { type: "image", creator: "export", body: String(content) };
  }
  if (meta.record === "txt") {
    return { type: "txt", creator: "export", body: String(content ?? "") };
  }
  // Renderer-owned capabilities return binary bytes so application code does
  // not need a browser Blob type merely to hand an export back to this policy.
  const blob =
    content instanceof Blob
      ? content
      : content instanceof Uint8Array
        ? new Blob([content.slice().buffer as ArrayBuffer], { type: meta.mime })
        : new Blob([String(content ?? "")], { type: `${meta.mime};charset=utf-8` });
  return {
    type: "file",
    blob,
    mime: meta.mime,
    size: blob.size,
    origName: name,
    icon: { base: "px-file-text" },
  };
}
