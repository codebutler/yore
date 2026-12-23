// The camera on Linux: the portal asks the user whether this app may use it
// (`org.freedesktop.portal.Camera`), and SDL reads it over PipeWire
// (../camera.ts). The portal keeps the answer, by the app.
import type { CameraHost } from "../../camera.ts";
import { createNativeCameraHost } from "../camera.ts";
import { nativeCameraError } from "../camera-permission.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { number, readProperties, text } from "./dbus/objects.ts";
import { Variant } from "./dbus/wire.ts";

const PORTAL = "org.freedesktop.portal.Desktop";
const PATH = "/org/freedesktop/portal/desktop";
const CAMERA = "org.freedesktop.portal.Camera";
const REQUEST = "org.freedesktop.portal.Request";
const ALLOWED = 0;
const REFUSED = 1;
/** How long a camera that may be used takes to give its first picture. */
const START_MS = 15_000;

type PortalBus = Pick<DBusConnection, "name" | "call" | "subscribe" | "onLost">;

/** Nobody here asks the user: a desktop without a portal, or one without a
 *  camera's. Every program there uses the camera as it likes. */
const isMissing = (error: unknown): boolean =>
  error instanceof DBusError &&
  /\.(ServiceUnknown|NameHasNoOwner|UnknownInterface|UnknownMethod|UnknownObject)$/.test(
    error.code,
  );

/** Resolves once this app may use the camera; rejects, saying why, where not.
 *  It takes as long as the user does. */
export async function askForCamera(bus: PortalBus, token = `yore_${newToken()}`): Promise<void> {
  try {
    const camera = await readProperties(bus, PORTAL, PATH, CAMERA);
    if (camera["IsCameraPresent"] === false)
      throw nativeCameraError("NotFoundError: this computer has no camera");
    await answered(bus, token);
  } catch (error) {
    if (!isMissing(error)) throw error;
    console.warn("[camera] nobody here asks whether it may be used:", String(error));
  }
}

const newToken = () => crypto.randomUUID().replaceAll("-", "");

async function answered(bus: PortalBus, token: string): Promise<void> {
  // An older portal has another place for its answer, which it says.
  const places = new Set([`${PATH}/request/${bus.name.slice(1).replaceAll(".", "_")}/${token}`]);
  const early = new Map<string, number>();
  let settle: (answer: number) => void = () => {};
  const answer = new Promise<number>((resolve, reject) => {
    settle = resolve;
    bus.onLost(() => {
      reject(new Error("The camera portal went away"));
    });
  });
  answer.catch(() => {});
  const stop = bus.subscribe(
    { sender: PORTAL, pathNamespace: `${PATH}/request`, interface: REQUEST, member: "Response" },
    ({ path = "", body = [] }) => {
      const said = number(body[0]);
      if (places.has(path)) settle(said);
      else early.set(path, said);
    },
  );
  try {
    const [place] = await bus.call({
      destination: PORTAL,
      path: PATH,
      interface: CAMERA,
      member: "AccessCamera",
      signature: "a{sv}",
      body: [new Map([["handle_token", new Variant("s", token)]])],
    });
    places.add(text(place));
    const said = early.get(text(place));
    if (said !== undefined) settle(said);
    const outcome = await answer;
    if (outcome === ALLOWED) return;
    throw nativeCameraError(
      outcome === REFUSED
        ? "NotAllowedError: the camera may not be used"
        : "NotAllowedError: nobody could be asked whether the camera may be used",
    );
  } finally {
    stop();
  }
}

/** The camera host over the native library at `library`. It has nothing that
 *  tells a person from the background. */
export function createLinuxCameraHost(library: string, bus: () => Promise<PortalBus>): CameraHost {
  let native: CameraHost | null = null;
  return {
    async open(constraints) {
      await askForCamera(await bus());
      native ??= createNativeCameraHost(library, {
        segments: false,
        permissionTimeoutMs: START_MS,
        unanswered: "The camera gives no picture; another program may be using it",
      });
      return native.open(constraints);
    },
  };
}
