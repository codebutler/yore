// Which file sessions a program's windows have open, so that a save which
// names its window joins the window's session. One per filesystem.

import type { Window } from "../../../gui/toolkit.ts";
import type { WriteOptions } from "../../files.ts";
import { changeContext } from "./answered-save.ts";
import type { WriteCtx } from "./file-records.ts";
import { rewordContext } from "./reword.ts";

export function createWindowSessions() {
  const tables = new WeakMap<Window, Map<string, string>>();
  return {
    /** Who a write is from. */
    context(opts?: WriteOptions): WriteCtx | undefined {
      if (!opts) return undefined;
      const win = opts.window;
      const table = win ? tables.get(win) : undefined;
      const source = win?.app() ?? undefined;
      return {
        session: opts.session ?? null,
        ...(table ? { sessionFor: (id: string) => table.get(id) } : {}),
        ...(source ? { source } : {}),
        ...rewordContext(opts),
        ...changeContext(opts),
      };
    },
    begin(win: Window, id: string, sid: string): void {
      let table = tables.get(win);
      if (!table) tables.set(win, (table = new Map<string, string>()));
      table.set(id, sid);
    },
    end(win: Window, id: string, sid: string): void {
      const table = tables.get(win);
      if (table?.get(id) === sid) table.delete(id);
    },
  };
}
