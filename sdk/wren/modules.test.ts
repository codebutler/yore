// `import "<name>" for …` loads a module the embedder registered (VMOptions
// .modules; wren_host.c's loadModuleFn): lazily, once, on both backends. A
// module sees "main"'s plumbing by importing "main", and an import may be
// repeated (the fork's idempotent import), so a REPL line or a second
// concatenated file can state it again.

import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createVM } from "./index.ts";
import { bindHost } from "./bindings/dispatch.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { AppFactoryContext, AppManifest } from "../system/apps.ts";
import type { Program } from "../system/program/internal/program.ts";
import { emitWrenModule } from "./bindings/emit-wren.ts";
import { emitProgram } from "./gen/emit-ts.ts";
import { readProgram } from "./gen/program.ts";
import { createTestVM, until } from "./test-vm.ts";

// The permission prompt ("Allow scripts to control Demo?") answers what the
// app-service tests say (mocked for those tests only, below).
let permissionAnswer: unknown = false;
const asked: string[] = [];
const realDialog = { ...(await import("../system/dialog/internal/open-dialog.ts")) };
const { bindAppRuntime } = await import("../system/apps.ts");
const { createAppRuntime } = await import("../system/apps/internal/app-runtime.ts");
const { bindIdentityPersistence } =
  await import("../system/identity/internal/identity-persistence.ts");
const { generateKeypair } = await import("../system/identity/internal/keys.ts");
const { makeProgram } = await import("../system/program/internal/program.ts");

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a registered module loads once, on first import`, async () => {
    let out = "";
    const errors: string[] = [];
    const vm = await createVM({
      thread,
      write: (text) => (out += text),
      onError: (_type, module, line, message) =>
        errors.push(`${module}:${String(line)}: ${message}`),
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
      await vm.dispose();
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
    // Every other dialog stays real; the mock is undone after these tests.
    await mock.module("../system/dialog/internal/open-dialog.ts", () => ({
      ...realDialog,
      openDialog: (opts: Parameters<typeof realDialog.openDialog>[0]) => {
        if (opts.title !== "Script Permission") return realDialog.openDialog(opts);
        asked.push(opts.title);
        return Promise.resolve(permissionAnswer);
      },
    }));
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
          // The real sdk/system below is a symlink; its bus.ts must read as
          // this tree's sdk/system/bus.ts.
          preserveSymlinks: true,
          noEmit: true,
        },
      }),
    );
    mkdirSync(join(root, "sdk/wren"), { recursive: true });
    symlinkSync(join(REPO, "sdk/wren/bindings"), join(root, "sdk/wren/bindings"));
    symlinkSync(join(REPO, "sdk/system"), join(root, "sdk/system"));
    for (const file of ["wren.ts", "index.ts"])
      put(
        `apps/demo/${file}`,
        readFileSync(join(import.meta.dir, "gen/fixtures/apps/demo", file), "utf8") +
          // A bus property beside the committed fixture's functions (its
          // import is this tree's, not the fixture directory's).
          (file === "wren.ts"
            ? `\nimport { property } from "../../sdk/system/bus.ts";\n/** The demo's mood. */\nexport const mood = property<string>("yore.demo.mood", "calm");\n`
            : ""),
      );
    for (const [path, text] of emitProgram(readProgram(root, ["apps/demo/wren.ts"])))
      put(path, text);
    const dir = pathToFileURL(join(root, "sdk/wren/generated/apps/demo")).href;
    const index = (await import(`${dir}/index.ts`)) as { MODULE: typeof MODULE };
    const host = (await import(`${dir}/host.ts`)) as { bindings: typeof bindings };
    MODULE = index.MODULE;
    bindings = host.bindings;
  });
  afterAll(async () => {
    await mock.module("../system/dialog/internal/open-dialog.ts", () => realDialog);
    rmSync(root, { recursive: true, force: true });
  });

  /** A desktop whose apps are `catalog`, and whose saved script permissions
   *  are `permissions`, for the length of `body`. */
  async function withApps(
    catalog: Record<string, AppManifest>,
    body: () => Promise<void>,
    permissions: Record<string, string> = {},
  ) {
    const keys = generateKeypair();
    const releaseIdentity = bindIdentityPersistence({
      getIdentity: () =>
        Promise.resolve({
          ...keys,
          screenName: "Ada",
          prefs: { scriptAppPermissions: permissions },
        }),
      setIdentity: () => Promise.resolve(),
      readNeighborIdentity: () => Promise.resolve(null),
      writeNeighborIdentity: () => Promise.resolve(),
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
        windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: () => Promise.reject(new Error("No development host")),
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
  async function programVM(program?: Program) {
    let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
    const host = bindHost(bindings, {
      interpretLibrary: (src) => requiredFixtureValue(vm, "vm").interpret(src, { library: true }),
      ...(program ? { program } : {}),
    });
    vm = await createTestVM({
      stdlib: true,
      methods: host.methods,
      modules: { [MODULE.path]: emitWrenModule(MODULE.descriptors, MODULE.path) },
    });
    return {
      vm,
      dispose: () => {
        // The VM's own teardown settles on its own; the test does not wait.
        void vm.dispose();
        host.dispose();
      },
    };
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

  test("a program that ships with the desktop calls without being asked", async () => {
    const { manifest, state } = demoApp();
    await withApps({ demo: manifest }, async () => {
      permissionAnswer = false;
      asked.length = 0;
      const program = makeProgram({
        title: "Cards",
        path: "/Apps/Personal",
        shipped: true,
        end() {},
      });
      const { vm, dispose } = await programVM(program);
      try {
        expect(await vm.interpret('import "demo" for Demo\nSystem.print(Demo.echo("x"))')).toBe(0);
        expect(vm.output()).toBe("demo: x\n");
        expect(asked).toEqual([]);
        expect(state.echoes()).toBe(1);
      } finally {
        dispose();
      }
    });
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
  test("a bus property is read without loading the app", async () => {
    const { manifest, state } = demoApp();
    await withApps(
      { demo: manifest },
      async () => {
        const { property } = await import("../system/bus.ts");
        const { vm, dispose } = await programVM();
        try {
          expect(await vm.interpret('import "demo" for Demo\nSystem.print(Demo.mood)')).toBe(0);
          property("yore.demo.mood", "calm").set("busy");
          expect(await vm.interpret("System.print(Demo.mood)")).toBe(0);
          expect(vm.output()).toBe("calm\nbusy\n");
          expect(state.loads).toBe(0);
        } finally {
          dispose();
          property("yore.demo.mood", "calm").set("calm");
        }
      },
      { demo: "always" },
    );
  }, 30_000);

  test("a bus property's changes stop once the program's permission is revoked", async () => {
    const { manifest, state } = demoApp();
    await withApps(
      { demo: manifest },
      async () => {
        const { property } = await import("../system/bus.ts");
        const { setPref, PERMISSIONS } = {
          ...(await import("../system/identity/internal/keys.ts")),
          PERMISSIONS: (await import("../system/scripting/internal/permissions.ts"))
            .PERMISSIONS_PREF_KEY,
        };
        const mood = property("yore.demo.mood", "calm");
        const { vm, dispose } = await programVM();
        try {
          expect(
            await vm.interpret(
              'import "demo" for Demo\nDemo.onMoodChange {|e| System.print(e.value) }',
            ),
          ).toBe(0);
          mood.set("busy");
          await until(() => vm.output() === "busy\n", "the first change delivered");
          await setPref(PERMISSIONS, { demo: "never" });
          mood.set("sleepy");
          mood.set("calm");
          // Give the queued deliveries their turns: none reaches the block.
          for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
          expect(vm.output()).toBe("busy\n");
          expect(state.loads).toBe(0);
        } finally {
          dispose();
          mood.set("calm");
        }
      },
      { demo: "always" },
    );
  }, 30_000);

  test("a change whose permission check fails is dropped with a warning", async () => {
    const { manifest } = demoApp();
    await withApps(
      { demo: manifest },
      async () => {
        const { property } = await import("../system/bus.ts");
        const keys = await import("../system/identity/internal/keys.ts");
        const mood = property("yore.demo.mood", "calm");
        const { vm, dispose } = await programVM();
        const warnings: unknown[][] = [];
        const warn = spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
          warnings.push(a);
        });
        let broken: { mockRestore(): void } | null = null;
        try {
          expect(
            await vm.interpret(
              'import "demo" for Demo\nDemo.onMoodChange {|e| System.print(e.value) }',
            ),
          ).toBe(0);
          mood.set("busy");
          await until(() => vm.output() === "busy\n", "the first change delivered");
          // The saved answers cannot be read: the next change's check throws.
          broken = spyOn(keys, "loadOrCreate").mockImplementation(() =>
            Promise.reject(new Error("the identity store is gone")),
          );
          mood.set("sleepy");
          await until(
            () => warnings.some((w) => String(w[0]).includes("demo.mood was dropped")),
            "the dropped change warned",
          );
          expect(vm.output()).toBe("busy\n");
        } finally {
          broken?.mockRestore();
          warn.mockRestore();
          dispose();
          mood.set("calm");
        }
      },
      { demo: "always" },
    );
  }, 30_000);
});
