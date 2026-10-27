// local-keys.ts — which keys a keyboard control handles itself.
//
// A focused control that handles keys (a list's arrows, a slider's) makes
// plain-key shortcuts step aside: the key press carries `inLocalControl`. A
// control that says WHICH keys it handles (`interactions.localKeys`, a closed
// list of `KeyboardEvent.key` values) only claims those; a plain `o` or Delete
// pressed on a focused tool-palette button still reaches the command that
// owns it. A control that declares no list claims every key, as before.
// The DOM renderer carries the list in the `data-yore-local-keys` attribute
// (empty: every key; otherwise a JSON array); Skia reads the same two
// interaction values from the scene.

/** The two interaction values that decide whether a key is a control's own. */
export interface LocalKeyInteractions {
  readonly keyboard?: boolean;
  readonly localKeys?: readonly string[];
}

/** Whether a focused control with these interactions handles `key` itself. */
export function interactionKeyIsLocal(interactions: LocalKeyInteractions, key: string): boolean {
  if (interactions.keyboard !== true) return false;
  return interactions.localKeys === undefined || interactions.localKeys.includes(key);
}

/** The attribute value that carries a control's local keys, or null when the
 *  control handles no keys (no attribute). */
export function localKeysAttribute(interactions: LocalKeyInteractions): string | null {
  if (interactions.keyboard !== true) return null;
  return interactions.localKeys === undefined ? "" : JSON.stringify(interactions.localKeys);
}

/** Whether an attribute value written by `localKeysAttribute` claims `key`. */
export function localKeysAttributeAllows(value: string, key: string): boolean {
  if (value === "") return true;
  try {
    const keys: unknown = JSON.parse(value);
    return Array.isArray(keys) ? keys.includes(key) : true;
  } catch {
    // An unreadable list claims everything: the safe side of the old rule.
    return true;
  }
}
