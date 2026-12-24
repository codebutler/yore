// Why a large write would not fit: the one rule and wording of every
// filesystem's `storageQuotaShortfall`.

/** Left free for everything else. */
const HEADROOM = 256 * 1024 * 1024;

export function checkByteCount(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw new TypeError("Storage capacity check needs a nonnegative byte count");
}

/** What to tell the user when `needed` bytes do not fit in `free`; null when
 *  they do. */
export function storageShortfall(
  needed: number,
  free: number | undefined,
  storage: "disk space" | "browser storage",
): string | null {
  if (free === undefined || !Number.isFinite(free) || free < 0)
    return "Storage capacity is unknown on this host. The download cannot start safely.";
  const available = Math.max(0, free - HEADROOM);
  if (needed <= available) return null;
  const gb = (n: number) => (n / (1024 * 1024 * 1024)).toFixed(1);
  return (
    `Not enough ${storage}: ` +
    `need ${gb(needed)} GB but only ${gb(available)} GB is available. ` +
    "Free up space and try again."
  );
}

export const SHORTFALL_UNCHECKED =
  "The storage capacity check failed. The download cannot start safely; try again.";
