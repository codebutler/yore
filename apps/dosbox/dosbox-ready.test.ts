import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../vendor/sucrase/sucrase.mjs";
import { required } from "../../sdk/std/testing/required.ts";

const source = readFileSync(new URL("./dosbox-worker.ts", import.meta.url), "utf8");
const { code } = transform(source, { transforms: ["typescript"], disableESTransforms: true });

interface Scope {
  onmessage: ((event: { data: unknown }) => Promise<void>) | null;
  postMessage(value: unknown): void;
}

for (const phase of ["initialization", "file"] as const) {
  test(`DOSBox ${phase} failure reaches the boot owner with its original reason`, async () => {
    const failure = { phase };
    const rejections: unknown[] = [];
    class BootPromise<T> extends Promise<T> {
      constructor(
        executor: (
          resolve: (value: T | PromiseLike<T>) => void,
          reject: (reason: unknown) => void,
        ) => void,
      ) {
        super((resolve, reject) => {
          executor(resolve, (reason) => {
            rejections.push(reason);
            reject(reason);
          });
        });
      }
    }
    const messages: unknown[] = [];
    const scope: Scope = {
      onmessage: null,
      postMessage(value) {
        messages.push(value);
      },
    };
    const timers = new Set<number>();
    let nextTimer = 0;
    // Dos() answers a boot promise; main() resolves to the command interface.
    const command = { on() {}, shell() {}, exit() {} };
    const boot = {
      ready(callback: (fs: object, main: () => object) => unknown) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Exercise the vendor's non-Error failure identity without normalizing it.
        if (phase === "initialization") return Promise.reject(failure);
        queueMicrotask(() => {
          callback(
            {
              fs: {},
              createFile() {
                // oxlint-disable-next-line typescript/only-throw-error -- The fixture deliberately throws a non-Error reason to verify identity preservation.
                throw failure;
              },
            },
            () => command,
          );
        });
        return Promise.resolve({ fs: {}, main: () => command });
      },
    };
    const loadModule = (url: string): Promise<unknown> => {
      if (url.endsWith("dosbox-worker-host.ts"))
        return Promise.resolve({
          installDosboxWorkerHost: () => ({
            canvas: () => ({}),
            loadDos: () => Promise.resolve(() => boot),
          }),
        });
      if (url.endsWith("worker-frame-publisher.ts"))
        return Promise.resolve({ workerFramePublisher: () => () => {} });
      if (url.endsWith("futex.ts"))
        return Promise.resolve({ SyncVfsClient: function syncClientFixture() {} });
      if (url.endsWith("emscripten-vfs-fs.ts")) return Promise.resolve({ createVfsFs: () => ({}) });
      throw new Error(`Unexpected worker module ${url}`);
    };
    // Execute the service-worker output unchanged except for its dynamic module
    // loader, supplied here at the pinned host ABI. Each run gets a fresh scope.
    // oxlint-disable-next-line typescript/no-implied-eval -- Exercise emitted classic worker code with controlled host modules in this test.
    const runWorker = new Function(
      "self",
      "loadModule",
      "setTimeout",
      "clearTimeout",
      "Promise",
      code.replace(/\bimport\(/g, "loadModule("),
    );
    Reflect.apply(runWorker, undefined, [
      scope,
      loadModule,
      () => {
        const id = ++nextTimer;
        timers.add(id);
        return id;
      },
      (id: number) => {
        timers.delete(id);
      },
      BootPromise,
    ]);
    await required(
      scope.onmessage,
      "worker installs its message owner",
    )({
      data: {
        type: "boot",
        base: "https://worker.test/",
        canvas: {},
        ...(phase === "file"
          ? { program: { bytes: new Uint8Array([1]), name: "BROKEN.EXE" } }
          : {}),
      },
    });
    expect(rejections.some((reason) => reason === failure)).toBe(true);
    expect(timers.size).toBe(0);
    expect(messages).toContainEqual({ type: "err", text: "BOOT FAILED: [object Object]" });
  });
}
