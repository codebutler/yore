/** Preserve the GUI's existing JavaScript compatibility coercions at authored
 * value boundaries, without widening public/Wren parameter declarations. */
export function explicitTrue(value: unknown): boolean {
  return value === true;
}
export function numericValue(value: unknown): number {
  return Number(value);
}
export function textValue(value: unknown): string {
  return String(value);
}
export function emptyText(value: string | null | undefined): string {
  return value ?? "";
}
