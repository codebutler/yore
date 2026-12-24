// A worker app with two shared documents, for the app-worker tests: one that
// is only shared (nothing of it is written), and one whose file the disk
// refuses.

import type { AppFactoryContext } from "../../../apps.ts";
import type { DocumentCfg } from "../../../documents/model.ts";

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
  return {
    async show() {
      for (const shared of [cfg("Shared"), refused])
        await context.windows.mount({
          app: "shared-documents-fixture",
          title: shared.appLabel,
          label: shared.appLabel,
          instanceKey: shared.appLabel,
          minimized: true,
          document: shared,
        });
    },
    hide() {},
    isVisible: () => false,
    /** The documents whose session was left, in order. */
    left: () => left,
  };
}
