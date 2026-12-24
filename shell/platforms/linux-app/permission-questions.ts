// That this program asks for a permission, told to the desktop: it keeps from
// its windows what other programs and other computers send, for as long.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../sdk/platform/native/linux/desktop-bus.ts";
import type { PermissionQuestionHost } from "../../../sdk/platform/permission-questions.ts";

export function linuxPermissionQuestions(
  bus: () => Promise<Pick<DBusConnection, "call">>,
): PermissionQuestionHost {
  let asking = 0;
  /** One after the other, or the last would not be the one that holds. */
  let told: Promise<unknown> = Promise.resolve();
  const tell = () => {
    const on = asking > 0;
    told = Promise.all([bus(), told])
      .then(([made]) => askDesktop(made as DBusConnection, "AskPermission", "b", [on]))
      // Another desktop does not know of it, and has its own rules.
      .catch(() => false);
    return told;
  };
  return {
    async asking() {
      // Each waits, though the first has told it: that may be on its way.
      asking++;
      await tell();
      let over = false;
      return () => {
        if (over) return;
        over = true;
        asking--;
        if (!asking) void tell();
      };
    },
  };
}
