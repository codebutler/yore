// What sdk/lib/archive/internal/backends.ts uses of libarchive.js.

/** A file in an open archive, read on demand. */
export interface ArchiveFile {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  extract(): Promise<File>;
}

export interface OpenArchive {
  getFilesArray(): Promise<{ file: string | ArchiveFile; path: string }[]>;
  hasEncryptedData(): Promise<boolean>;
  usePassword(password: string): Promise<void>;
  close(): Promise<void>;
}

export const Archive: {
  /** `getWorker` makes the worker each archive opened after it runs in. */
  init(options: { getWorker(): Worker }): unknown;
  open(file: Blob): Promise<OpenArchive>;
};
