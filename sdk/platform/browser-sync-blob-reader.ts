/** Worker-only synchronous reads for engines whose filesystem ABI cannot await. */
declare const FileReaderSync: { new (): { readAsArrayBuffer(blob: Blob): ArrayBuffer } };

export function createSynchronousBlobReader(): (blob: Blob) => Uint8Array<ArrayBuffer> {
  const reader = new FileReaderSync();
  return (blob) => new Uint8Array(reader.readAsArrayBuffer(blob));
}
