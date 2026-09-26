/** Whether a native input/textarea's normalized `type` supports text selection. */
export function supportsTextSelection(type: string): boolean {
  return (
    type === "text" ||
    type === "search" ||
    type === "url" ||
    type === "tel" ||
    type === "password" ||
    type === "textarea"
  );
}
