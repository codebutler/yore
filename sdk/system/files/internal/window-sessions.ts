// Which file sessions a program's windows have open, so that a save which
// names its window joins the window's session. One per filesystem.

import type { Window } from "../../../gui/toolkit.ts";
import type { WriteOptions } from "../../files.ts";
import { changeContext } from "./answered-save.ts";
import type { WriteCtx } from "./file-records.ts";
import { rewordContext } from "./reword.ts";

export function createWindowSessions() {
  const tables = new WeakMap<Window, Map<string, string>>();
  const opened = new Map<string, number>();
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
    /** A window has the file `id` open, until what this answers is called. */
    opens(id: string): () => void {
      opened.set(id, (opened.get(id) ?? 0) + 1);
      let isOpen = true;
      return () => {
        if (!isOpen) return;
        isOpen = false;
        const left = (opened.get(id) ?? 1) - 1;
        if (left) opened.set(id, left);
        else opened.delete(id);
      };
    },
    isOpen: (id: string): boolean => opened.has(id),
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
