// Browser-owned values that cannot cross renderer-neutral serialization boundaries.

/** Whether an object belongs to the browser document tree. */
export function isDocumentNode(value: object): boolean {
  return typeof Node !== "undefined" && value instanceof Node;
}
