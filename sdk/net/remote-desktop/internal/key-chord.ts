import { propertyAt } from "../../../std/record.ts";
import type { DesktopKeySample } from "../../remote-desktop.ts";

type Modifier = "ctrl" | "alt" | "shift" | "meta";
type KeyIdentity = Pick<DesktopKeySample, "key" | "code" | "keyCode" | "location">;

const modifierKeys: Record<Modifier, KeyIdentity> = {
  ctrl: { key: "Control", code: "ControlLeft", keyCode: 17, location: 1 },
  alt: { key: "Alt", code: "AltLeft", keyCode: 18, location: 1 },
  shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, location: 1 },
  meta: { key: "Meta", code: "MetaLeft", keyCode: 91, location: 1 },
};

const specialKeys: Record<string, KeyIdentity> = {
  escape: { key: "Escape", code: "Escape", keyCode: 27, location: 0 },
  enter: { key: "Enter", code: "Enter", keyCode: 13, location: 0 },
  tab: { key: "Tab", code: "Tab", keyCode: 9, location: 0 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8, location: 0 },
  delete: { key: "Delete", code: "Delete", keyCode: 46, location: 0 },
  insert: { key: "Insert", code: "Insert", keyCode: 45, location: 0 },
  home: { key: "Home", code: "Home", keyCode: 36, location: 0 },
  end: { key: "End", code: "End", keyCode: 35, location: 0 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33, location: 0 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34, location: 0 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38, location: 0 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40, location: 0 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, location: 0 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39, location: 0 },
  space: { key: " ", code: "Space", keyCode: 32, location: 0 },
};

function modifier(token: string): Modifier | null {
  if (token === "ctrl" || token === "control") return "ctrl";
  if (token === "alt" || token === "option") return "alt";
  if (token === "shift") return "shift";
  if (token === "meta" || token === "cmd" || token === "command") return "meta";
  return null;
}

function identity(token: string, shifted: boolean): KeyIdentity | null {
  const name = token === "esc" ? "escape" : token === "return" ? "enter" : token;
  const special = propertyAt(specialKeys, name);
  if (special) return special;
  if (/^f(?:[1-9]|1[0-2])$/.test(name)) {
    const number = Number(name.slice(1));
    return {
      key: `F${String(number)}`,
      code: `F${String(number)}`,
      keyCode: 111 + number,
      location: 0,
    };
  }
  if (/^[a-z]$/.test(name)) {
    const upper = name.toUpperCase();
    return {
      key: shifted ? upper : name,
      code: `Key${upper}`,
      keyCode: upper.charCodeAt(0),
      location: 0,
    };
  }
  if (/^[0-9]$/.test(name)) {
    const number = Number(name);
    return {
      key: shifted ? ")!@#$%^&*(".charAt(number) : name,
      code: `Digit${name}`,
      keyCode: 48 + number,
      location: 0,
    };
  }
  return null;
}

/** Translate a typed chord into physical down/up events for the host. */
export function remoteKeyChord(value: string): DesktopKeySample[] | null {
  if (!value || value.length > 80) return null;
  const tokens = value
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  if (tokens.some((part) => !part)) return null;
  const active = { ctrl: false, alt: false, shift: false, meta: false };
  const sequence: DesktopKeySample[] = [];
  const sample = (kind: "down" | "up", key: KeyIdentity): DesktopKeySample => ({
    kind,
    ...key,
    modifiers: { ...active },
    repeat: false,
    composing: false,
  });
  const held: Modifier[] = [];
  for (const token of tokens.slice(0, -1)) {
    const name = modifier(token);
    if (!name || active[name]) return null;
    active[name] = true;
    held.push(name);
    sequence.push(sample("down", modifierKeys[name]));
  }
  const token = tokens.at(-1);
  if (token === undefined) return null;
  const key = identity(token, active.shift);
  if (!key) return null;
  sequence.push(sample("down", key), sample("up", key));
  for (const name of held.reverse()) {
    active[name] = false;
    sequence.push(sample("up", modifierKeys[name]));
  }
  return sequence;
}
