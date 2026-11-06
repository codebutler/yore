import { expect, test } from "bun:test";
import { createSandboxEnvironment } from "../../gui/internal/sandbox-environment.ts";
import { blankProject } from "./project-model.ts";
import { prepareProgram } from "./program-source.ts";
import { ProgramSession } from "./program-session.ts";
import { createFakes } from "./testing/fakes.ts";

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: session activity spans opening, startup phases, and every queued execute`, async () => {
    const { environment } = createSandboxEnvironment();
    const owner = new ProgramSession({ environment, program: { title: "Activity", path: "" } });
    const prepared = await prepareProgram(blankProject(), { readLibrary: async () => null });
    if (!prepared.ok) throw new Error("fixture preparation failed");
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const release = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
    let calls = 0;
    const fakes = createFakes({
      apps: () => {
        const i = calls++;
        entered[i]!.resolve();
        return release[i]!.promise;
      },
    });
    try {
      expect(owner.busy).toBe(false);
      const opening = owner.open(prepared.program, { thread, hosts: { bindings: fakes.bindings } });
      expect(owner.busy).toBe(true);
      await opening;
      expect(owner.busy).toBe(false);
      const stages: string[] = [];
      expect(
        (
          await owner.bootstrap(prepared.program, {
            executed(stage) {
              stages.push(stage);
              // The previous interpret has returned, but bootstrap is not idle.
              expect(owner.busy).toBe(true);
            },
          })
        ).result.rc,
      ).toBe(0);
      expect(stages).toEqual(["compile", "construction"]);
      expect(owner.busy).toBe(false);
      let starts = 0;
      const started = await owner.start(
        {
          ...prepared.program,
          startup: { form: null, source: "null", followup: "null" },
        },
        () => {
          starts++;
          // Includes the gap before the first and followup interprets queue.
          expect(owner.busy).toBe(true);
          return undefined;
        },
      );
      expect(started.followup?.rc).toBe(0);
      expect(starts).toBe(2);
      expect(owner.busy).toBe(false);
      const first = owner.execute(
        'import "system/scripting/apps" for Apps\nApps.tell("probe", "first", null)',
      );
      const second = owner.execute('Apps.tell("probe", "second", null)');
      await entered[0]!.promise;
      expect(calls).toBe(1);
      expect(owner.busy).toBe(true);
      release[0]!.resolve(null);
      expect((await first).rc).toBe(0);
      expect(owner.busy).toBe(true);
      await entered[1]!.promise;
      release[1]!.resolve(null);
      expect((await second).rc).toBe(0);
      expect(owner.busy).toBe(false);
    } finally {
      for (const held of release) held.resolve(null);
      await owner.dispose();
      environment.dispose();
    }
  });
}

test("session startup activity clears when an adapter option or observer throws", async () => {
  const { environment } = createSandboxEnvironment();
  const owner = new ProgramSession({ environment, program: { title: "Activity", path: "" } });
  const prepared = await prepareProgram(blankProject(), { readLibrary: async () => null });
  if (!prepared.ok) throw new Error("fixture preparation failed");
  try {
    await owner.open(prepared.program, { thread: "main" });
    const bootstrapError = await owner
      .bootstrap(prepared.program, {
        executed() {
          expect(owner.busy).toBe(true);
          throw new Error("observer failed");
        },
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((bootstrapError as Error).message).toBe("observer failed");
    expect(owner.busy).toBe(false);
    const startError = await owner
      .start(prepared.program, () => {
        expect(owner.busy).toBe(true);
        throw new Error("options failed");
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((startError as Error).message).toBe("options failed");
    expect(owner.busy).toBe(false);
  } finally {
    await owner.dispose();
    environment.dispose();
  }
});
