/** The host wire and stored designer values use JavaScript's String coercion.
 * Keep custom toString/Symbol.toPrimitive behavior and thrown-value identity. */
export function valueText(value: unknown): string {
  return String(value);
}
