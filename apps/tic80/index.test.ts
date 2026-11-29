import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { beforeEach, expect, test } from "bun:test";
import { create } from "./index.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import type { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import type { buildTic80View } from "./view.ts";
import type { createTic80Driver } from "./tic80-window.ts";

const calls = { boot: 0, openFile: 0, show: 0 };
const context = { appId: "tic80" } as AppFactoryContext;

const dependencies: NonNullable<Parameters<typeof create>[1]> = {
  toolkitApp: ((
    _context: unknown,
    _options: unknown,
    build: (chrome: unknown) => unknown,
    hooks: { onShow?: (value: unknown) => void | Promise<void> },
  ) => {
    const instance = build({});
    return {
      async show() {
        calls.show += 1;
        await hooks.onShow?.(instance);
      },
      hide() {},
      isVisible: () => false,
      active: () => instance,
      onQuit() {},
    };
  }) as typeof toolkitApp,
  buildView: (() => ({ host: {} })) as typeof buildTic80View,
  createDriver: (() => ({
    boot: () => {
      return fixturePromise(() => {
        calls.boot += 1;
        return true;
      });
    },
    openFile: () => {
      return fixturePromise(() => {
        calls.openFile += 1;
      });
    },
    teardown: async () => {},
  })) as typeof createTic80Driver,
};

beforeEach(() => {
  calls.boot = 0;
  calls.openFile = 0;
  calls.show = 0;
});

test("show boots TIC-80 in the normal path", async () => {
  const app = create(context, dependencies);
  await app.show();
  expect(calls.show).toBe(1);
  expect(calls.boot).toBe(1);
});

test("cold openFile skips throwaway onShow boot and delegates to driver openFile", async () => {
  const app = create(context, dependencies);
  await app.openFile({ path: "/Home/test.tic" });
  expect(calls.show).toBe(1);
  expect(calls.boot).toBe(0);
  expect(calls.openFile).toBe(1);
});

test("openFile without a path is ignored", async () => {
  const app = create(context, dependencies);
  await app.openFile({});
  expect(calls.show).toBe(0);
  expect(calls.boot).toBe(0);
  expect(calls.openFile).toBe(0);
});
