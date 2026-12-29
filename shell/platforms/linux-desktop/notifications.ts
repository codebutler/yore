// The desktop's notification service (org.freedesktop.Notifications): what
// any program shows appears as Yore's own notice, and what the user does with
// it is reported back.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import type { DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { NoticeLog } from "./notice-log.ts";
import { noticePictures, squared, type NoticePictures } from "./notice-pictures.ts";
import type { StatusPicture } from "./status-items.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import * as time from "../../../sdk/std/time.ts";
import { notifyGuest, type GuestNotification } from "../../../sdk/system/notify/internal/guest.ts";

const NAME = "org.freedesktop.Notifications";
const PATH = "/org/freedesktop/Notifications";

/** A body as plain text: programs send simple markup whether or not a
 *  desktop says it reads it. */
export function plainBody(body: string): string {
  return body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(b|i|u|a|img)(\s[^<>]*)?>/gi, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** `actions` is a flat list, key then label; the key "default" is a click on
 *  the notice itself. */
export function readActions(actions: DBusValue | undefined) {
  const flat = list(actions).map(text);
  const buttons: { readonly key: string; readonly label: string }[] = [];
  let whole = false;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const [key = "", label = ""] = [flat[i], flat[i + 1]];
    if (key === "default") whole = true;
    else buttons.push({ key, label });
  }
  return { whole, buttons };
}

/** A picture that is not square keeps its shape. */
const whole = (picture: StatusPicture | null) =>
  picture && "pixels" in picture ? { pixels: squared(picture.pixels) } : picture;

export async function serveNotifications(
  bus: DBusConnection,
  options: {
    /** Lets the program answering an action bring its window forward. */
    activationToken(): string;
    /** What a program is called, by its desktop entry. */
    nameOf(entry: string): string;
    /** Whether a program's notifications are shown now. */
    shows(program: string, urgent: boolean): boolean;
    readonly log: NoticeLog;
    readonly pictures: NoticePictures;
    show?: typeof notifyGuest;
  },
): Promise<() => void> {
  const show = options.show ?? notifyGuest;
  const shown = new Map<number, GuestNotification>();
  let last = 0;
  const close = (id: number, reason: number) => {
    if (!shown.delete(id)) return;
    bus.emit(PATH, NAME, "NotificationClosed", { signature: "uu", body: [id, reason] });
  };
  const invoke = (id: number, key: string) => {
    bus.emit(PATH, NAME, "ActivationToken", {
      signature: "us",
      body: [id, options.activationToken()],
    });
    bus.emit(PATH, NAME, "ActionInvoked", { signature: "us", body: [id, key] });
  };
  const stop = bus.serve(PATH, [
    {
      name: NAME,
      methods: {
        GetCapabilities: {
          in: "",
          out: "as",
          call: () => [["body", "actions", "persistence", "icon-static"]],
        },
        GetServerInformation: { in: "", out: "ssss", call: () => ["Yore", "Yore", "1", "1.2"] },
        CloseNotification: {
          in: "u",
          out: "",
          call([id]) {
            const notice = shown.get(number(id));
            close(number(id), 3);
            notice?.dismiss();
            return undefined;
          },
        },
        Notify: {
          in: "susssasa{sv}i",
          out: "u",
          call([name, replaces, icon, summary, body, actions, hints, expires]) {
            const before = number(replaces);
            const replaced = shown.get(before);
            // One that was not shown is still the same one when it changes.
            const known = replaced ?? options.log.all().some((each) => each.id === before);
            const id = known ? before : (last = (last % 0xffff_ffff) + 1);
            // Its closing is not the new one's.
            shown.delete(id);
            replaced?.dismiss();
            const { whole: all, buttons } = readActions(actions);
            const about = properties(hints);
            const urgency = number(about["urgency"] ?? 1);
            const timeout = number(expires);
            const entry = text(about["desktop-entry"] ?? "").replace(/\.desktop$/, "");
            const program = entry || text(name);
            const programName = text(name) || (entry && options.nameOf(entry)) || "A program";
            const shows = options.shows(program, urgency === 2);
            // One that is news only for a moment is not looked up later.
            if (about["transient"] !== true)
              options.log.put({
                id,
                program,
                programName,
                title: text(summary),
                text: plainBody(text(body)),
                at: time.now(),
                shown: shows,
              });
            if (!shows) {
              // Whoever waits for an answer hears that there is none, once
              // they know which it is.
              setTimeout(() => {
                bus.emit(PATH, NAME, "NotificationClosed", { signature: "uu", body: [id, 1] });
              });
              return [id];
            }
            const drawn = noticePictures(
              about,
              { program, entry, icon: text(icon) },
              options.pictures,
            );
            const notice = show(
              plainBody(text(body)) || text(summary),
              {
                ...(text(body) ? { title: text(summary) } : {}),
                from: { name: plainName(programName), icon: drawn.icon },
                laterIcon: drawn.laterIcon.then(whole),
                picture: drawn.picture.then(whole),
                actions: buttons.map((button) => button.label),
                urgency: urgency === 0 || urgency === 2 ? urgency : 1,
                // -1 leaves it to us; a critical one stays until it is seen.
                ...(timeout >= 0 ? { timeout } : urgency === 2 ? { timeout: 0 } : {}),
              },
              (index) => {
                const button = buttons[index];
                if (button) invoke(id, button.key);
              },
              (reason) => {
                if (shown.get(id) === notice) close(id, reason);
              },
              all
                ? () => {
                    invoke(id, "default");
                  }
                : undefined,
            );
            shown.set(id, notice);
            return [id];
          },
        },
      },
      signals: { NotificationClosed: "uu", ActionInvoked: "us", ActivationToken: "us" },
    },
  ]);
  if (!(await bus.own(NAME))) {
    stop();
    throw new Error("Another program shows the notifications here");
  }
  return () => {
    bus.disown(NAME);
    stop();
    for (const notice of shown.values()) notice.dismiss();
    shown.clear();
  };
}
