// A worker app with two shared documents, for the app-worker tests: one that
// is only shared (nothing of it is written), and one whose file the disk
// refuses. On request two more, whose save never ends as the app quits: one
// had been saved before.

import type { AppFactoryContext } from "../../../apps.ts";
import { noteChange, noteChangesSaved } from "../../../documents/internal/unsaved-changes.ts";
import { saveForQuit, type DocumentCfg, type DocWin } from "../../../documents/model.ts";

export function create(context: AppFactoryContext) {
  const left: string[] = [];
  const cfg = (name: string): DocumentCfg => ({
    app: "shared-documents-fixture",
    appLabel: name,
    open: () => {},
    stopSharing: () => {
      left.push(name);
      return Promise.resolve();
    },
  });
  const refused: DocumentCfg = {
    ...cfg("Refused"),
    save: () => Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" })),
  };
  const stuck: DocumentCfg = {
    ...cfg("Stuck"),
    stopSharing: () => undefined,
    save: () => new Promise<never>(() => {}),
  };
  const shown: { win: DocWin; document: DocumentCfg }[] = [];
  const mount = async (document: DocumentCfg) => {
    const name = document.appLabel;
    const win = await context.windows.mount({
      app: "shared-documents-fixture",
      title: name,
      label: name,
      instanceKey: name,
      minimized: true,
      document,
    });
    shown.push({ win, document });
    return win;
  };
  return {
    async show() {
      for (const shared of [cfg("Shared"), refused]) await mount(shared);
    },
    async showStuck() {
      await mount(stuck);
      const win = await mount({ ...stuck, appLabel: "Kept" });
      noteChangesSaved(win, noteChange(win));
    },
    async onQuit() {
      await Promise.allSettled(shown.map(({ win, document }) => saveForQuit([win], document)));
    },
    hide() {},
    isVisible: () => false,
    /** The documents whose session was left, in order. */
    left: () => left,
  };
}
