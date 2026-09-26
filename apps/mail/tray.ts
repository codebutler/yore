import { add as addTray, update as updateTray } from "../../shell/taskbar/tray.ts";
import { setMailUnread } from "../../sdk/system/awareness/internal/awareness-state.ts";

let registered = false;
let lastCount = 0;

/** @param {{ onClick?: () => void }} [opts] */
export function ensureTray({ onClick }: { onClick?: () => void } = {}) {
  if (registered) return;
  registered = true;
  addTray({
    id: "mail",
    label: "Mail",
    icon: "px-mail",
    onClick: onClick || (() => {}),
  });
  updateTray("mail", { attention: lastCount > 0 });
  setMailUnread(lastCount);
}

export function updateUnread(count: number) {
  lastCount = count;
  setMailUnread(count);
  if (!registered) return;
  updateTray("mail", {
    attention: count > 0,
    label: count > 0 ? `Mail — ${count} unread` : "Mail",
  });
}
