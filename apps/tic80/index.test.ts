import { beforeEach, expect, mock, test } from "bun:test";

const calls = {
  boot: 0,
  openFile: 0,
  show: 0,
};

mock.module("../../sdk/system/windows/internal/toolkit-app.ts", () => ({
  toolkitApp: (
    _context: unknown,
    _opts: unknown,
    build: (chrome: unknown) => unknown,
    hooks: { onShow?: (value: unknown) => void },
  ) => {
    const inst = build({});
    return {
      async show() {
        calls.show += 1;
        await hooks.onShow?.(inst);
      },
      hide() {},
      isVisible() {
        return false;
      },
      active() {
        return inst;
      },
      onQuit() {},
    };
  },
}));

mock.module("./view.ts", () => ({
  buildTic80View: (_chrome: unknown) => ({
    host: {},
  }),
}));

mock.module("./tic80-window.ts", () => ({
  createTic80Driver: (_host: unknown) => ({
    boot: async () => {
      calls.boot += 1;
      return true;
    },
    openFile: async (_entry: unknown) => {
      calls.openFile += 1;
    },
    teardown: async () => {},
  }),
}));

const { create } = await import("./index.ts");
const context = { appId: "tic80" } as Parameters<typeof create>[0];

beforeEach(() => {
  calls.boot = 0;
  calls.openFile = 0;
  calls.show = 0;
});

test("show boots TIC-80 in the normal path", async () => {
  const app = create(context);
  await app.show();
  expect(calls.show).toBe(1);
  expect(calls.boot).toBe(1);
});

test("cold openFile skips throwaway onShow boot and delegates to driver openFile", async () => {
  const app = create(context);
  await app.openFile({ path: "/Home/test.tic" });
  expect(calls.show).toBe(1);
  expect(calls.boot).toBe(0);
  expect(calls.openFile).toBe(1);
});

test("openFile without a path is ignored", async () => {
  const app = create(context);
  await app.openFile({});
  expect(calls.show).toBe(0);
  expect(calls.boot).toBe(0);
  expect(calls.openFile).toBe(0);
});
