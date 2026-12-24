type GrabKeys = readonly string[] | "all";

const LIST_NAV_GRABS = new Set(["command-palette", "quick-open", "address-field-edit"]);
const MENU_GRABS = new Set(["select"]);
const LIST_NAV_KEYS: readonly string[] = ["Escape", "ArrowUp", "ArrowDown", "Enter"];
const MENU_KEYS: readonly string[] = [
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  " ",
  "Home",
  "End",
  "Tab",
];
const SLIDE_PRESENT_KEYS: readonly string[] = [
  "Escape",
  "ArrowRight",
  "ArrowLeft",
  "ArrowDown",
  "ArrowUp",
  " ",
  "Enter",
  "PageDown",
  "PageUp",
  "Home",
  "End",
  "Backspace",
  "b",
  "B",
  "w",
  "W",
];

/** The keys main hands to a worker's key handler while it is registered, and
 *  so takes from whatever has the focus: main cannot wait for the handler's
 *  answer. A handler that needs more than Escape says so in its `keys` (an
 *  open menu: all of them); a list is known by name here. The rest get Escape alone, since any other
 *  key would be one the user cannot type while the handler is up. */
export function keysForGrab(name: string, declared?: GrabKeys): GrabKeys {
  if (declared) return declared;
  if (LIST_NAV_GRABS.has(name)) return LIST_NAV_KEYS;
  if (MENU_GRABS.has(name)) return MENU_KEYS;
  if (name === "slide-present") return SLIDE_PRESENT_KEYS;
  return ["Escape"];
}
