/** The host wire and stored designer values use JavaScript's String coercion.
 * Keep custom toString/Symbol.toPrimitive behavior and thrown-value identity. */
export function valueText(value: unknown): string {
  return String(value);
}

/** Match native template interpolation, including its distinct Symbol error. */
export function templateText(value: unknown): string {
  // oxlint-disable-next-line typescript/restrict-template-expressions -- This helper must preserve native template coercion and its Symbol failure.
  return `${value}`;
}
