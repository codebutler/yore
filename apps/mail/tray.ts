// Mail tray icon — an attention dot while the Inbox has unread mail. The tray
// belongs to one app instance: create() makes it and onQuit disposes it, so
// relaunching after a quit or killApp puts the icon back.

import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  onClick as onTrayClick,
} from "../../sdk/system/tray.ts";
import { setMailUnread } from "../../sdk/system/awareness.ts";

export interface MailTray {
  /** Put the icon in the tray (once per instance), showing the last count. */
  ensure(): void;
  /** Record the Inbox's unread count; shown on the icon while it is up. */
  updateUnread(count: number): void;
  /** Take the icon out. */
  dispose(): void;
}

export function createMailTray({ onClick }: { onClick: () => void }): MailTray {
  let installed = false;
  let lastCount = 0;

  function paint(): void {
    updateTray("mail", {
      attention: lastCount > 0,
      label: lastCount > 0 ? `Mail — ${String(lastCount)} unread` : "Mail",
    });
  }

  return {
    ensure() {
      if (installed) return;
      installed = true;
      addTray({ id: "mail", label: "Mail", icon: "px-mail" });
      onTrayClick("mail", onClick);
      paint();
      setMailUnread(lastCount);
    },
    updateUnread(count) {
      lastCount = count;
      setMailUnread(count);
      if (installed) paint();
    },
    dispose() {
      if (!installed) return;
      installed = false;
      removeTray("mail");
    },
  };
}
