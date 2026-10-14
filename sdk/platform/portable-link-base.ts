/** The web entry point for this desktop, selected by its host composition. */
let current: string | null = null;
export function portableLinkBase(): string {
  if (current === null) throw new Error("Portable link base is not bound");
  return current;
}
export function bindPortableLinkBase(value: string): () => void {
  if (current !== null) throw new Error("Portable link base is already bound");
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new TypeError("Portable links require a web entry point");
  url.search = "";
  url.hash = "";
  current = url.href;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    current = null;
  };
}
