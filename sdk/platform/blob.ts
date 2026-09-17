// Blob encoding capability. Native FileReader mechanics stay below the app
// boundary; callers receive the closed data-URL value they need for exports.

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("blobToDataUrl: reader returned no data URL"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("blobToDataUrl: failed to read blob"));
    reader.readAsDataURL(blob);
  });
}
