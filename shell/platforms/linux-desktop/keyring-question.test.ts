// The keyring's question as a mounted dialog: how it goes, and that whoever
// waits behind it comes to their turn.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { memoryWidgetState } from "../../../sdk/gui/internal/host-services.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { SecretQuestion } from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { createTurns } from "../../../sdk/platform/native/linux/turns.ts";
import { bindAppRuntime } from "../../../sdk/system/apps.ts";
import type { AppRuntime } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { installDesktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../../sdk/system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../../../sdk/system/windows/mount.ts";
import { askPrivately } from "./keyring-dialog.ts";
import { whileLocked } from "./keyring-login.ts";

const UNLOCK: SecretQuestion = {
  kind: "password",
  title: "Unlock Saved Passwords",
  message: "Enter your login password.",
  description: "",
  warning: "",
  choosing: false,
  choice: "",
  chosen: false,
  continueLabel: "Unlock",
  cancelLabel: "Not Now",
  asker: { keyring: true, program: "", process: "" },
};

let host: ReturnType<typeof recordingWindowEnvironment>;
let opened: Promise<Window>;
let releases: (() => void)[];

beforeEach(() => {
  host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const mounted = Promise.withResolvers<Window>();
  opened = mounted.promise;
  releases = [
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        mounted.resolve(win);
        return win;
      },
    }),
    () => {
      mounts.dispose();
    },
    () => {
      system.dispose();
    },
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
  ];
});

afterEach(() => {
  for (const release of releases) release();
  host.environment.dispose();
});

test("a keyring opened by another way takes the question away, and the next turn comes", async () => {
  const turns = createTurns();
  const lettingGo: unknown[][] = [];
  let locked = true;
  let looks = 0;
  const atLogin = async () => {
    const done = await turns();
    try {
      return await whileLocked(
        () => {
          looks++;
          return Promise.resolve(locked);
        },
        (gone) =>
          askPrivately(UNLOCK, {
            signal: new AbortController().signal,
            gone,
            keepPrivate:
              () =>
              (...given: unknown[]) => {
                lettingGo.push(given);
              },
          }),
        1,
      );
    } finally {
      done();
    }
  };
  const answer = atLogin();
  const next = turns();
  const win = await opened;
  expect(win.lifecycle).toBe("mounted");
  expect(lettingGo).toEqual([]);
  locked = false;
  expect(await answer).toBeNull();
  (await next)();
  expect(win.lifecycle).toBe("disposed");
  expect(lettingGo).toEqual([[]]);
  const seen = looks;
  await Bun.sleep(10);
  expect(looks).toBe(seen);
});

test("a question nobody needs before it is up answers too", async () => {
  expect(
    await askPrivately(UNLOCK, {
      signal: new AbortController().signal,
      gone: AbortSignal.abort(),
      keepPrivate: () => () => {},
    }),
  ).toBeNull();
});

test("at the desktop's end it goes, lets go once with nothing, and does not answer", async () => {
  const ending = new AbortController();
  const lettingGo: unknown[][] = [];
  let answered = false;
  void askPrivately(UNLOCK, {
    signal: ending.signal,
    keepPrivate:
      () =>
      (...given: unknown[]) => {
        lettingGo.push(given);
      },
  }).then(() => {
    answered = true;
  });
  const win = await opened;
  ending.abort();
  await Bun.sleep(20);
  expect(lettingGo).toEqual([[]]);
  expect(win.lifecycle).toBe("disposed");
  expect(answered).toBe(false);
});
