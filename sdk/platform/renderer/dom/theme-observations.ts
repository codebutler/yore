// DOM theme projection observations; shared callers receive only values.
type Dispose = () => void;
/** Fire when `<html data-accent>` changes. Safe to call without a document. */
export function onAccentChange(handler: () => void): Dispose {
  const root = (globalThis as typeof globalThis & { document?: Document }).document
    ?.documentElement;
  if (!root || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(handler);
  observer.observe(root, { attributes: true, attributeFilter: ["data-accent"] });
  return () => observer.disconnect();
}
