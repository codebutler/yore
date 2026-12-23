// Making an ArchiveReader over something other than the real decoders and the
// desktop's files. The class is public and its constructor private, so
// archive.ts hands its maker here. The archives of a test
// (sdk/wren/runtime/test-archives.ts) are made with it: they are the real
// reader, so its rules, codes and messages are the real ones.

import type { ArchiveReader } from "../../archive.ts";
import type { Backend } from "./backends.ts";
import type { ExtractTarget } from "./extract.ts";
import type { entryIcon } from "./icon.ts";

/** What a reader uses outside the archive; what is absent is the desktop's. */
export interface ReaderOptions {
  /** Closes the archive when aborted. */
  readonly signal?: AbortSignal | undefined;
  /** Where extracted files go. */
  readonly target?: ExtractTarget;
  /** A file's own icon; one that throws has none. */
  readonly icon?: typeof entryIcon;
  /** The URL of a picture, sound or video that has been read. */
  readonly url?: (path: string) => string;
  /** Tells the caller of a file done; the next file waits for it. */
  readonly report?: (tell: () => void) => Promise<void>;
}

type Maker = (backend: Backend, options: ReaderOptions) => ArchiveReader;

let maker: Maker | null = null;

/** archive.ts gives its maker as it loads. */
export function provideReaderMaker(make: Maker): void {
  maker = make;
}

/** An open archive over `backend`. */
export function makeReader(backend: Backend, options: ReaderOptions): ArchiveReader {
  if (!maker) throw new Error("sdk/lib/archive.ts is not loaded.");
  return maker(backend, options);
}
