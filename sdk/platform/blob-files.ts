// Which file a Blob reads, and which Blob an address names, where the host
// knows: a decoder in the system's own libraries reads the file itself, and a
// film is not put into memory for it. A Blob or an address nobody noted here is
// read as any other is.

const files = new WeakMap<Blob, string>();
const addresses = new Map<string, Blob>();

/** `blob` is the whole of the file at `path`, which can be opened by that name
 *  for as long as the Blob is there. */
export function noteBlobFile(blob: Blob, path: string): void {
  files.set(blob, path);
}

/** The file `blob` is the whole of, or null where that is not known. Keep the
 *  Blob until the file is open. */
export function blobFile(blob: Blob): string | null {
  return files.get(blob) ?? null;
}

/** An address of `blob`, for as long as it is not let go of. */
export function createBlobAddress(blob: Blob): {
  readonly address: string;
  release(): void;
} {
  const address = URL.createObjectURL(blob);
  if (files.has(blob)) addresses.set(address, blob);
  return {
    address,
    release() {
      addresses.delete(address);
      URL.revokeObjectURL(address);
    },
  };
}

/** The Blob `address` names, if it reads a file that is known. */
export function fileBlobAt(address: string): Blob | null {
  return addresses.get(address) ?? null;
}
