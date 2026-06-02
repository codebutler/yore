// Pure, browser-free formatting helpers. No VFS / DOM / storage imports —
// imports cleanly under `bun test`.

/** Format a byte count as a human-readable string (e.g. "1.4 KB", "2.30 GB"). */
export function formatBytes(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
