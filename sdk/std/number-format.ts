/**
 * Number formatting shared by Wren programs and TypeScript apps. Wren's
 * Num.toString has different precision from JavaScript's formatting methods.
 *
 * @wren-service NumberFormat
 * @wren-thread vm
 */

/** Round to significant decimal digits, then write the shortest decimal form. */
export function significant(value: number, digits: number): string {
  return parseFloat(value.toPrecision(digits)).toString();
}

/** Write a number in scientific notation with this many fractional digits. */
export function exponential(value: number, digits: number): string {
  return value.toExponential(digits);
}

/**
 * A byte count as a size in decimal units: "512 B", "41 KB", "491 MB", "2.5 GB".
 *
 * Kilo-, mega- and gigabytes are powers of ten, as a disc or a download is
 * sold, so one size reads the same in the Setup wizard, Settings ▸ Packages
 * and an app's own catalog. Kilobytes and megabytes are whole; gigabytes and
 * larger keep one decimal. A count that is negative or not finite gives "".
 *
 * @example
 * ```wren
 * import "std/number-format" for NumberFormat
 * System.print(NumberFormat.byteSize(491192320)) //> 491 MB
 * System.print(NumberFormat.byteSize(2500000000)) //> 2.5 GB
 * ```
 * @example
 * ```ts
 * import { byteSize } from "../../sdk/std/number-format.ts";
 * const label = `Download ${byteSize(491_192_320)}`; // "Download 491 MB"
 * ```
 */
export function byteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1e3) return `${String(Math.round(bytes))} B`;
  if (bytes < 999.5e3) return `${String(Math.round(bytes / 1e3))} KB`;
  if (bytes < 999.5e6) return `${String(Math.round(bytes / 1e6))} MB`;
  const units = ["GB", "TB", "PB"];
  let v = bytes / 1e9;
  let i = 0;
  while (v >= 999.95 && i < units.length - 1) {
    v /= 1e3;
    i++;
  }
  return `${v.toFixed(1).replace(/\.0$/, "")} ${String(units[i])}`;
}
