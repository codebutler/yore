export interface HandlerManifest {
  openMimes?: readonly string[];
  openExts?: readonly string[];
}

export interface FileHandlerEntry {
  creator?: unknown;
  mime?: string;
  name?: string;
  origName?: string;
}

export interface DetectedHandler {
  openWith?: string;
  mime?: string;
}

export function extensionClaimants(
  fileName: string,
  apps: Record<string, HandlerManifest>,
): string[] {
  const lower = fileName.toLowerCase();
  return Object.entries(apps)
    .filter(([, app]) => app.openExts?.some((ext) => lower.endsWith("." + ext)))
    .map(([id]) => id);
}

export function needsContentDetection(
  entry: FileHandlerEntry,
  apps: Record<string, HandlerManifest>,
): boolean {
  if (typeof entry.creator === "string" && Object.hasOwn(apps, entry.creator)) return false;
  return extensionClaimants(entry.origName || entry.name || "", apps).length > 1;
}

export function resolveFileHandler(
  entry: FileHandlerEntry,
  apps: Record<string, HandlerManifest>,
  detection?: DetectedHandler | null,
): string | null {
  if (typeof entry.creator === "string" && Object.hasOwn(apps, entry.creator)) return entry.creator;
  if (detection?.openWith && Object.hasOwn(apps, detection.openWith)) return detection.openWith;
  const mime = detection?.mime || entry.mime;
  if (mime) {
    const match = Object.entries(apps).find(([, app]) => app.openMimes?.includes(mime));
    if (match) return match[0];
  }
  return extensionClaimants(entry.origName || entry.name || "", apps)[0] || null;
}
