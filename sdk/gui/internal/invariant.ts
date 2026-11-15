/** A renderer/controller invariant, checked at the point where owned state is
 * consumed. This never decodes unknown input or invents a missing capability. */
export function requiredValue<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}
