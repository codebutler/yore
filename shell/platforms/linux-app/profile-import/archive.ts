// Reads a browser's profile archive from its beginning to its end, one part
// after another. It is checked as it is read: nothing in it is known to be
// whole before the last line was.
import {
  parseProfileBundle,
  type ProfileBundleEvent,
  type ProfileBundleHeader,
  type ProfileBundleSection,
} from "../../../../sdk/platform/profile-bundle.ts";
import {
  parseUserFsTransfer,
  type UserFsTransferItem,
} from "../../../../sdk/system/files/internal/user-fs-transfer.ts";

export interface ArchiveParts {
  /** The largest file, and the most of its JSON, that is read into memory. */
  readonly most: { readonly fileBytes: number; readonly storageBytes: number };
  /** Before anything else. */
  readonly header?: (header: ProfileBundleHeader) => void;
  /** Preferences and what services keep, as JSON. */
  readonly storage?: (json: string) => void | Promise<void>;
  /** The keys, encrypted. */
  readonly identity?: (envelope: string) => void;
  /** Files, then their versions, with their content. */
  readonly file?: (item: UserFsTransferItem) => void | Promise<void>;
  /** The bytes of what is not taken from it. */
  readonly rest?: (section: ProfileBundleSection, bytes: number) => void;
  /** Called with the bytes read so far. */
  readonly progress?: (bytes: number) => void;
}

/** (An encrypted key and a name take a few hundred.) */
const IDENTITY_BYTES = 1024 * 1024;

/** What one section holds. Ends with the section. */
async function* contentOf(
  events: AsyncIterator<ProfileBundleEvent>,
  progress: (bytes: number) => void,
): AsyncGenerator<Uint8Array> {
  for (;;) {
    const next = await events.next();
    if (next.done) throw new TypeError("The archive ends in the middle");
    const event = next.value;
    if (event.kind === "section-end") return;
    if (event.kind !== "section-chunk") throw new TypeError("The archive's parts are mixed up");
    progress(event.bytes.length);
    yield event.bytes;
  }
}

async function textOf(chunks: AsyncIterable<Uint8Array>, most: number): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let bytes = 0;
  for await (const chunk of chunks) {
    if ((bytes += chunk.length) > most) throw new TypeError("a part of it is too large");
    parts.push(decoder.decode(chunk, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

export type ArchiveEnd = Extract<ProfileBundleEvent, { readonly kind: "end" }>;

/** Reads the archive through, to its last line; rejects where it is damaged or
 *  cut off. */
export async function readArchive(
  source: AsyncIterable<Uint8Array>,
  parts: ArchiveParts,
): Promise<ArchiveEnd> {
  const events = parseProfileBundle(source)[Symbol.asyncIterator]();
  let read = 0;
  let end: ArchiveEnd | null = null;
  const progress = (bytes: number) => {
    read += bytes;
    parts.progress?.(read);
  };
  try {
    for (;;) {
      const next = await events.next();
      if (next.done) break;
      const event = next.value;
      if (event.kind === "head") parts.header?.(event.header);
      else if (event.kind === "end") end = event;
      else if (event.kind === "section-start") {
        const { section } = event;
        const chunks = contentOf(events, progress);
        if (section === "storage" && parts.storage)
          await parts.storage(await textOf(chunks, parts.most.storageBytes));
        else if (section === "identity" && parts.identity)
          parts.identity(await textOf(chunks, IDENTITY_BYTES));
        else if (section === "user-fs" && parts.file)
          for await (const item of parseUserFsTransfer(chunks, {
            maxBlobBytes: parts.most.fileBytes,
          }))
            await parts.file(item);
        else {
          let bytes = 0;
          for await (const chunk of chunks) bytes += chunk.length;
          parts.rest?.(section, bytes);
        }
        // Whoever read it may have stopped at its last line.
        for await (const _more of chunks);
      } else throw new TypeError("The archive's parts are mixed up");
    }
  } finally {
    await events.return(undefined);
  }
  if (!end) throw new TypeError("The archive has no end");
  return end;
}
