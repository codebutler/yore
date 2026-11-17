import { propertyAt } from "../../../std/record.ts";
// An app's name and icon for a history session row (version-groups.ts
// names implicit sources — scripts, Filer — itself).

import { APPS } from "../../apps.ts";
import type { AppFace } from "./version-groups.ts";

export function appFaceOf(id: string): AppFace | null {
  const m = propertyAt(APPS, id);
  if (!m) return null;
  return { name: m.label, icon: m.icon ? m.icon.replace(/^px-/, "") : undefined };
}
