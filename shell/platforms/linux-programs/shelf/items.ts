// What a shelf keeps of each of its games, as it is written down.
import { programName } from "../../../../sdk/platform/native/linux/made-apps.ts";

export type ShelfValue = string | number | boolean;

export interface ShelfItem {
  /** Names it in addresses, files and its windows: it never changes. */
  readonly id: string;
  readonly name: string;
  /** Where it is, or what the emulator calls it. */
  readonly place: string;
  /** A picture of its own, a file. Only one that is always there has it. */
  readonly picture?: string;
  /** Shown in the Start menu. */
  readonly menu: boolean;
  /** Its settings, those that are not as they come. */
  readonly values: Readonly<Record<string, ShelfValue>>;
}

const isValue = (value: unknown): value is ShelfValue =>
  ["string", "number", "boolean"].includes(typeof value);

function readItem(value: unknown): ShelfItem | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, name, place, menu, values } = value as Record<string, unknown>;
  if (typeof id !== "string" || !id || typeof name !== "string" || typeof place !== "string")
    return null;
  return {
    id,
    name,
    place,
    menu: menu === true,
    values: Object.fromEntries(
      Object.entries(typeof values === "object" && values ? values : {}).filter(
        (entry): entry is [string, ShelfValue] => isValue(entry[1]),
      ),
    ),
  };
}

/** The items `text` keeps; what is none is left out. */
export function readItems(text: string | null): ShelfItem[] {
  try {
    const list: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? list.map(readItem).filter((item) => item !== null) : [];
  } catch {
    return [];
  }
}

/** An id for `name` that none of `taken` is. */
export function freeId(name: string, taken: readonly string[]): string {
  let base = "game";
  try {
    base = programName(name).replaceAll(".", "-");
  } catch {
    // A name of no letter that is one here.
  }
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${String(n)}`;
  return id;
}
