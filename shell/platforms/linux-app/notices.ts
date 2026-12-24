// A Yore app's notifications, through the desktop's own service: they stay
// when the app's window closes and look the same on another desktop's.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { NotifyWorkerTransport } from "../../../sdk/system/notify/internal/transport.ts";
import type { NotifyOptions } from "../../../sdk/system/notify.ts";

const NAME = "org.freedesktop.Notifications";
const at = { destination: NAME, path: "/org/freedesktop/Notifications", interface: NAME };

export function busNotices(
  /** The session bus, opened with the first notice. */
  session: () => Promise<DBusConnection>,
  app: { readonly id: string; readonly name: string },
): NotifyWorkerTransport & {
  /** Resolves once the desktop has every notice so far. */
  told(): Promise<void>;
} {
  const pressed = new Map<number, (key: string) => void>();
  let listening = false;
  const sending = new Set<Promise<void>>();

  const listen = (bus: DBusConnection) => {
    if (listening) return;
    listening = true;
    const of = { sender: NAME, interface: NAME };
    bus.subscribe({ ...of, member: "ActionInvoked" }, ({ body = [] }) => {
      const [id, key] = body;
      if (typeof key === "string") pressed.get(Number(id))?.(key);
    });
    bus.subscribe({ ...of, member: "NotificationClosed" }, ({ body = [] }) => {
      pressed.delete(Number(body[0]));
    });
  };

  /** One notice, shown again in place as it changes. */
  function notice(
    first: string,
    opts: NotifyOptions,
    onAction: ((label: string) => void) | undefined,
  ) {
    let id = 0;
    let gone = false;
    // One after another: a change needs the id the first was given.
    let line: Promise<void> = Promise.resolve();
    const queue = (step: (bus: DBusConnection) => Promise<void>) => {
      const sent = line
        .then(async () => step(await session()))
        .catch((error: unknown) => {
          console.warn("[notify] the desktop did not take a notification:", String(error));
        })
        .then(() => {
          sending.delete(sent);
        });
      sending.add(sent);
      line = sent;
    };
    const show = (body: string, timeout: number, value: number | null = null) => {
      queue(async (bus) => {
        if (gone) return;
        listen(bus);
        const actions = opts.actions ?? [];
        const hints = new Map<DBusValue, DBusValue>([
          ["desktop-entry", new Variant("s", `computer.yore.${app.id}`)],
        ]);
        if (value !== null) hints.set("value", new Variant("i", value));
        const [given] = await bus.call({
          ...at,
          member: "Notify",
          signature: "susssasa{sv}i",
          body: [
            app.name,
            id,
            `computer.yore.${app.id}`,
            opts.title ?? body,
            opts.title === undefined ? "" : escapeMarkup(body),
            actions.flatMap((label, i) => [String(i), label]),
            hints,
            timeout,
          ],
        });
        id = Number(given);
        if (onAction)
          pressed.set(id, (key) => {
            const label = actions[Number(key)];
            if (label !== undefined) onAction(label);
          });
      });
    };
    show(first, opts.timeout ?? 4500);
    return {
      show,
      dismiss() {
        queue(async (bus) => {
          if (gone || !id) return;
          gone = true;
          pressed.delete(id);
          await bus.call({ ...at, member: "CloseNotification", signature: "u", body: [id] });
        });
      },
    };
  }

  return {
    async told() {
      while (sending.size) await Promise.all(sending);
    },
    show: (text, opts, onAction) => notice(text, opts, onAction),
    progress(text, opts, onAction) {
      let body = text;
      let last = "";
      const shown = notice(body, { ...opts, timeout: 0 }, onAction);
      return {
        update(progress) {
          body = progress.text ?? body;
          const share =
            progress.value !== undefined && progress.max
              ? Math.round((100 * progress.value) / progress.max)
              : null;
          const line = share === null ? body : `${body} (${String(share)}%)`;
          // A job reports far more often than its text changes.
          if (line === last) return;
          last = line;
          shown.show(line, 0, share);
        },
        done(final) {
          shown.show(final ?? body, 2000);
        },
        dismiss() {
          shown.dismiss();
        },
      };
    },
  };
}

function escapeMarkup(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
