// Local file selection capability. The transient native input is private to
// the platform; callers receive only the selected File value.

export function pickLocalFile(accept: string, onFile: (file: File) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.style.display = "none";
  document.body.appendChild(input);
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file) onFile(file);
  });
  input.click();
}

/** Whether the browser can grant access to a host directory. */
export function canPickHostDirectory(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

/** Whether a native drag payload contains files from outside Yore. */
export function dropCarriesFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/** Snapshot the native files carried by a drop payload. */
export function droppedFiles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  if (dataTransfer.items?.length) {
    for (const item of dataTransfer.items) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    return files;
  }
  for (const file of dataTransfer.files ?? []) files.push(file);
  return files;
}

/** Ask the browser to save an already-readable URL under a suggested filename. */
export function downloadUrl(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** The browser filesystem owns this cross-tab channel and must close it. */
export function openFileChangeChannel(): BroadcastChannel | null {
  return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yore-vfs");
}
