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
