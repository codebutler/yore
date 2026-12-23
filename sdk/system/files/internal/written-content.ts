// The content of a record that is being written, in whichever of its forms it
// comes: parts (`blobs`, what openWrite saves), one `blob`, or text or bytes as
// `body`. Every write goes by here, so that a form nobody knows is an error,
// and never an empty file where the user's was.

import { YoreError } from "../../../std/errors.ts";
import { coalesceBlob } from "./open-write.ts";

interface Forms {
  readonly blobs?: unknown;
  readonly blob?: unknown;
  readonly body?: unknown;
  readonly mime?: unknown;
}

function unknownForm(name: string, value: unknown): never {
  const made = (value as { constructor?: { name?: string } }).constructor?.name ?? typeof value;
  throw new TypeError(
    name === "body"
      ? `vfs.write: \`body\` must be a string — pass binary data via the \`blob:\` field (got ${made})`
      : `vfs.write: \`${name}\` must be ${name === "blob" ? "a Blob" : "a list of Blobs"} (got ${made})`,
  );
}

/** What a record holds: a Blob, text, or null where it has no content. */
export function contentOf(record: object): Blob | string | null {
  const { blobs, blob, body, mime } = record as Forms;
  if (blobs != null && !(Array.isArray(blobs) && blobs.every((part) => part instanceof Blob)))
    unknownForm("blobs", blobs);
  if (blob != null && !(blob instanceof Blob)) unknownForm("blob", blob);
  const parts: Blob[] | null | undefined = blobs;
  if (parts && (parts.length > 0 || !blob))
    return coalesceBlob(parts, typeof mime === "string" ? mime : undefined);
  if (blob) return blob;
  if (body == null || typeof body === "string") return body ?? null;
  if (body instanceof Blob) return body;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new Blob([body as BlobPart]);
  return unknownForm("body", body);
}

/** The record to send to another computer: its content is its `blob` or its
 *  text as `body`, and nothing else. One that has none is refused: an alias, or
 *  a file whose bytes nobody fetched, would be an empty file there. */
export function sendableRecord(record: object): object {
  const content = contentOf(record);
  const { type, name } = record as { type?: unknown; name?: unknown };
  if (content === null) {
    if (type === "folder") return record;
    const what = typeof name === "string" ? `“${name}”` : "This";
    throw new YoreError(`${what} has no content of its own to keep on another computer`, "ENOTSUP");
  }
  const { blobs: _parts, blob: _blob, body: _body, ...rest } = record as Record<string, unknown>;
  return { ...rest, ...(typeof content === "string" ? { body: content } : { blob: content }) };
}
