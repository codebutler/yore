// The FileReader an engine reads a disk with, for a worker that has none.
export class BlobFileReader {
  onload: ((event: { readonly target: { readonly result: ArrayBuffer } }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;

  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then(
      (result) => this.onload?.({ target: { result } }),
      (error: unknown) => {
        if (!this.onerror) throw error;
        this.onerror(error);
      },
    );
  }
}
