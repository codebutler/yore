// `import "<name>" for …` loads a module the embedder registered (VMOptions
// .modules; wren_host.c's loadModuleFn): lazily, once, on both backends. A
// module sees "main"'s plumbing by importing "main", and an import may be
// repeated (the fork's idempotent import), so a REPL line or a second
// concatenated file can state it again.

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createVM } from "./index.ts";
import { bindHost } from "./bindings/dispatch.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { AppFactoryContext, AppManifest } from "../system/apps.ts";
import { emitWrenModule } from "./bindings/emit-wren.ts";
import { emitProgram } from "./gen/emit-ts.ts";
import { findTaggedModules, readProgram } from "./gen/program.ts";
import { createTestVM } from "./test-vm.ts";

// The permission prompt ("Allow scripts to control Demo?") answers what the
// test says; every other dialog stays real (a module mock lasts the run).
let permissionAnswer: unknown = false;
const asked: string[] = [];
const realDialog = await import("../system/dialog.ts");
mock.module("../system/dialog.ts", () => ({
  ...realDialog,
  customDialog: (opts: Parameters<typeof realDialog.customDialog>[0]) => {
    if (opts.title !== "Script Permission") return realDialog.customDialog(opts);
    asked.push(opts.title);
    return { result: () => Promise.resolve(permissionAnswer) };
  },
}));
const { bindAppRuntime } = await import("../system/apps.ts");
const { createAppRuntime } = await import("../system/apps/internal/app-runtime.ts");
const { bindIdentityPersistence } =
  await import("../system/identity/internal/identity-persistence.ts");
const { generateKeypair } = await import("../system/identity/internal/keys.ts");

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a registered module loads once, on first import`, async () => {
    let out = "";
    const errors: string[] = [];
    const vm = await createVM({
      thread,
      write: (text) => (out += text),
      onError: (_type, module, line, message) => errors.push(`${module}:${line}: ${message}`),
      library: 'class Plumbing_ { static word { "plumbing" } }',
      modules: {
        greetings:
          'import "main" for Plumbing_\n' +
          'System.print("loaded")\n' +
          'class Greeter { static hi { "hello " + Plumbing_.word } }',
      },
    });
    try {
      expect(out).toBe("");
      expect(await vm.interpret('import "greetings" for Greeter\nSystem.print(Greeter.hi)')).toBe(
        0,
      );
      // Repeated, and aliased: the module does not run again.
      expect(
        await vm.interpret(
          'import "greetings" for Greeter\nimport "greetings" for Greeter as G\nSystem.print(G.hi)',
        ),
      ).toBe(0);
      expect(out).toBe("loaded\nhello plumbing\nhello plumbing\n");
      // A name a `var` declared cannot be taken by an import.
      expect(await vm.interpret('var Taken = 1\nimport "greetings" for Greeter as Taken')).toBe(1);
      errors.length = 0;
      expect(await vm.interpret('import "nowhere" for Thing')).toBe(2);
      expect(errors[0]).toContain("Could not load module 'nowhere'.");
    } finally {
      vm.dispose();
    }
  });
}

describe("app services", () => {
  const REPO = join(import.meta.dir, "../..");
  let root = "";
  let MODULE: { path: string; descriptors: Parameters<typeof emitWrenModule>[0] };
  let bindings: readonly ServiceBinding[];

  // The fixture app (sdk/wren/gen/fixtures/apps/demo), generated as the
  // build would: into sdk/wren/generated/apps/demo/ of a throwaway tree
  // whose binding machinery and system services are the real ones.
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "wren-app-service-"));
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    put(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "esnext",
          module: "esnext",
          moduleResolution: "bundler",
          allowImportingTsExtensions: true,
          noEmit: true,
        },
      }),
    );
    for (const file of ["wren.ts", "index.ts"])
      put(
        `apps/demo/${file}`,
        readFileSync(join(import.meta.dir, "gen/fixtures/apps/demo", file), "utf8"),
      );
    for (const [path, text] of emitProgram(readProgram(root, findTaggedModules(root))))
      put(path, text);
    symlinkSync(join(REPO, "sdk/wren/bindings"), join(root, "sdk/wren/bindings"));
    symlinkSync(join(REPO, "sdk/system"), join(root, "sdk/system"));
    const dir = pathToFileURL(join(root, "sdk/wren/generated/apps/demo")).href;
    ({ MODULE } = await import(`${dir}/index.ts`));
    ({ bindings } = await import(`${dir}/host.ts`));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** A desktop whose apps are `catalog`, and whose saved script permissions
   *  are `permissions`, for the length of `body`. */
  async function withApps(
    catalog: Record<string, AppManifest>,
    body: () => Promise<void>,
    permissions: Record<string, string> = {},
  ) {
    const keys = generateKeypair();
    const releaseIdentity = bindIdentityPersistence({
      getIdentity: async () => ({
        ...keys,
        screenName: "Ada",
        prefs: { scriptAppPermissions: permissions },
      }),
      setIdentity: async () => {},
      readNeighborIdentity: async () => null,
      writeNeighborIdentity: async () => {},
    });
    const release = bindAppRuntime(
      createAppRuntime({
        catalog,
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: async () => true },
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: async () => {
          throw new Error("No development host");
        },
      }),
    );
    try {
      await body();
    } finally {
      release();
      releaseIdentity();
    }
  }

  /** The fixture app's manifest; `loads` counts how often it was loaded. */
  function demoApp() {
    const state = { loads: 0, echoes: () => 0 };
    const manifest: AppManifest = {
      label: "Demo",
      kind: "app",
      module: async () => {
        state.loads++;
        const mod = await import("./gen/fixtures/apps/demo/index.ts");
        return {
          create: () => {
            const instance = mod.create();
            state.echoes = () => instance.echoes;
            return instance;
          },
        };
      },
    };
    return { manifest, state };
  }

  /** A plain VM (no app of its own) that can import the generated module. */
  async function programVM() {
    const host = bindHost(bindings);
    const vm = await createTestVM({
      stdlib: true,
      methods: host.methods,
      modules: { [MODULE.path]: emitWrenModule(MODULE.descriptors, MODULE.path) },
    });
    return { vm, dispose: () => (vm.dispose(), host.dispose()) };
  }

  test("a VM imports an app service", async () => {
    const { manifest, state } = demoApp();
    await withApps({ demo: manifest }, async () => {
      permissionAnswer = "once";
      asked.length = 0;
      const { vm, dispose } = await programVM();
      try {
        expect(
          await vm.interpret(
            'import "demo" for Demo\nSystem.print(Demo.echo("x"))\nSystem.print(Demo.echo("y"))\n' +
              'var p = Demo.place("Denver")\nSystem.print("%(p.name) %(p.miles)")',
          ),
        ).toBe(0);
        expect(vm.output()).toBe("demo: x\ndemo: y\nDenver 6\n");
        // The program was asked once, for the whole run.
        expect(asked).toEqual(["Script Permission"]);
        expect(state.echoes()).toBe(2);
      } finally {
        dispose();
      }
    });
  }, 30_000);

  test("a program without permission is refused before the app loads", async () => {
    const refused = async (permissions: Record<string, string>, prompts: string[]) => {
      const { manifest, state } = demoApp();
      await withApps(
        { demo: manifest },
        async () => {
          permissionAnswer = false; // dismissed: denied, nothing remembered
          asked.length = 0;
          const { vm, dispose } = await programVM();
          try {
            expect(await vm.interpret('import "demo" for Demo\nDemo.echo("x")')).toBe(2);
            expect(
              vm
                .errors()
                .map((e) => e.message)
                .join("\n"),
            ).toContain("PERMISSION_DENIED");
            expect(asked).toEqual(prompts);
            expect(state.loads).toBe(0);
          } finally {
            dispose();
          }
        },
        permissions,
      );
    };
    // Dismissing the prompt, and a saved Never (no prompt at all).
    await refused({}, ["Script Permission"]);
    await refused({ demo: "never" }, []);
  }, 30_000);

  test("a saved Always lets a program call without asking", async () => {
    const { manifest, state } = demoApp();
    await withApps(
      { demo: manifest },
      async () => {
        asked.length = 0;
        const { vm, dispose } = await programVM();
        try {
          expect(await vm.interpret('import "demo" for Demo\nSystem.print(Demo.echo("x"))')).toBe(
            0,
          );
          expect(vm.output()).toBe("demo: x\n");
          expect(asked).toEqual([]);
          expect(state.echoes()).toBe(1);
        } finally {
          dispose();
        }
      },
      { demo: "always" },
    );
  }, 30_000);

  test("an app that is not installed is UNKNOWN_APP", async () => {
    await withApps({}, async () => {
      asked.length = 0;
      const { vm, dispose } = await programVM();
      try {
        expect(await vm.interpret('import "demo" for Demo\nDemo.echo("x")')).toBe(2);
        expect(
          vm
            .errors()
            .map((e) => e.message)
            .join("\n"),
        ).toContain("UNKNOWN_APP");
        expect(asked).toEqual([]);
      } finally {
        dispose();
      }
    });
  }, 30_000);
});
