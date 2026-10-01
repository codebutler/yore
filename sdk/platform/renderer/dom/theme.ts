// Browser realization for document-wide shell theme state.

/** Apply the selected semantic accent to the shell document. */
export function applyShellAccent(id: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-accent", id);
}
