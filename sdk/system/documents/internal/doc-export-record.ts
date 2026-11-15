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
    let bytes: Uint8Array;
    if (content instanceof Uint8Array) bytes = content;
    else if (typeof content === "string") {
      const encoded = /^data:[^;,]+;base64,(.*)$/s.exec(content);
      const payload = encoded?.[1];
      if (payload === undefined)
        throw new Error("Image export must contain PNG bytes or a base64 data URL");
      bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    } else if (content instanceof Blob) {
      return {
        type: "image",
        creator: "export",
        blob: content,
        mime: meta.mime,
        size: content.size,
      };
    } else throw new Error("Image export must contain bytes");
    const blob = new Blob([bytes.slice().buffer], { type: meta.mime });
    return { type: "image", creator: "export", blob, mime: meta.mime, size: blob.size };
  }
  if (meta.record === "txt") {
    // oxlint-disable-next-line typescript/no-base-to-string -- text exports preserve native String coercion for renderer-owned values.
    return { type: "txt", creator: "export", body: String(content ?? "") };
  }
  // Renderer-owned capabilities return binary bytes so application code does
  // not need a browser Blob type merely to hand an export back to this policy.
  const blob =
    content instanceof Blob
      ? content
      : content instanceof Uint8Array
        ? new Blob([content.slice().buffer], { type: meta.mime })
        : // oxlint-disable-next-line typescript/no-base-to-string -- renderer text export intentionally uses native String coercion.
          new Blob([String(content ?? "")], { type: `${meta.mime};charset=utf-8` });
  return {
    type: "file",
    blob,
    mime: meta.mime,
    size: blob.size,
    origName: name,
    icon: { base: "px-file-text" },
  };
}
