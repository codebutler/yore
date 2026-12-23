import { expect, test } from "bun:test";
import { askForCamera } from "./camera.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { createMemoryBus } from "./dbus/memory-bus.ts";
import { properties, text } from "./dbus/objects.ts";

const PATH = "/org/freedesktop/portal/desktop";

/** A portal that answers `said`; "elsewhere" as one of old, at a place of its
 *  own choosing, and before its caller knows it. */
async function portal(
  bus: DBusConnection,
  said: number,
  { present = true, elsewhere = false } = {},
) {
  let asked = 0;
  await bus.own("org.freedesktop.portal.Desktop");
  bus.serve(PATH, [
    {
      name: "org.freedesktop.portal.Camera",
      properties: { IsCameraPresent: { signature: "b", read: () => present } },
      methods: {
        AccessCamera: {
          in: "a{sv}",
          out: "o",
          call([given], message) {
            asked++;
            const token = elsewhere ? "t" : text(properties(given)["handle_token"]);
            const sender = (message.sender ?? "").slice(1).replaceAll(".", "_");
            const place = `${PATH}/request/${sender}/${token}`;
            const answer = () => {
              bus.emit(place, "org.freedesktop.portal.Request", "Response", {
                signature: "ua{sv}",
                body: [said, new Map()],
              });
            };
            if (elsewhere) answer();
            else setTimeout(answer, 5);
            return [place];
          },
        },
      },
    },
  ]);
  return () => asked;
}
const refusal = (asked: Promise<void>) =>
  asked.then(
    () => null,
    (error: unknown) => error,
  );

test("the camera is used once the user allowed it", async () => {
  const bus = createMemoryBus();
  const asked = await portal(bus.connect(), 0);
  await askForCamera(bus.connect());
  expect(asked()).toBe(1);
});

test("an answer at another place, and one that came early, counts", async () => {
  const bus = createMemoryBus();
  await portal(bus.connect(), 0, { elsewhere: true });
  await askForCamera(bus.connect());
});

test("a refusal and a missing camera are told apart", async () => {
  const refused = createMemoryBus();
  await portal(refused.connect(), 1);
  expect(await refusal(askForCamera(refused.connect()))).toMatchObject({ name: "NotAllowedError" });
  const none = createMemoryBus();
  const asked = await portal(none.connect(), 0, { present: false });
  expect(await refusal(askForCamera(none.connect()))).toMatchObject({ name: "NotFoundError" });
  expect(asked()).toBe(0);
});

test("where nothing asks the user, the camera is used as by any program", async () => {
  await askForCamera(createMemoryBus().connect());
});
