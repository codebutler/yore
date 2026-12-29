import { expect, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import { blankProject, serializeProject } from "../../sdk/wren/runtime/project-model.ts";
import { packagedProject, takeOneState } from "./make-app.ts";
import { createProjectStore } from "./project-store.ts";
import { insertCode } from "./verbs.ts";

const CHOICE = {
  name: "Tidy",
  icon: "wrench",
  startMenu: true,
  desktop: false,
  target: null,
};
const free = { targetLabel: undefined, taken: () => false };

/** Make App over a real project store: `during` runs while the files it needs
 *  are read. */
function make(during: (round: number) => void) {
  const store = createProjectStore(blankProject());
  let saved = "";
  let rounds = 0;
  const made = takeOneState({
    save: () => {
      saved = store.serialize();
      return Promise.resolve();
    },
    read: () => (store.serialize() === saved ? { text: saved, project: store.snapshot() } : null),
    prepare: async (state) => {
      const { packaged } = packagedProject(state.project, CHOICE, free);
      await Promise.resolve();
      during(rounds++);
      return packaged;
    },
    take: (_state, packaged) => {
      store.restore(packaged, "Make App");
    },
  });
  return { store, made };
}

test("an edit that comes while the app is made is in the app, the project and the note", async () => {
  const { store, made } = make((round) => {
    if (round === 0) insertCode(store, { code: "// arrived meanwhile" });
  });
  const { state, prepared } = await made;
  expect(serializeProject(prepared)).toContain("arrived meanwhile");
  expect(store.serialize()).toContain("arrived meanwhile");
  expect(store.serialize()).toBe(serializeProject(prepared));
  // The text the app is judged by, before the choices were put in it.
  expect(state.text).toContain("arrived meanwhile");
  expect(packagedProject(state.project, CHOICE, free).packaged).toEqual(prepared);
});

test("a project that keeps changing is left as it is, and that is said", async () => {
  const { store, made } = make((round) => {
    insertCode(store, { code: `// ${String(round)}` });
  });
  const error = await made.then(
    () => null,
    (reason: unknown) => String(reason),
  );
  expect(error).toContain("is changing the project");
  expect(store.serialize()).toContain("// 0");
  expect(store.snapshot().project.name).not.toBe("Tidy");
});

test("the choices hold for the project as it is now; a target that is gone is said", () => {
  const project = blankProject();
  const { packaged, id } = packagedProject(project, CHOICE, {
    ...free,
    taken: (other) => other === "tidy",
  });
  expect(id).toBe("tidy-2");
  expect(packaged.project).toMatchObject({ name: "Tidy", icon: "", defaultTarget: "tidy-2" });
  expect(required(packaged.project.app.entries[0], "entry").label).toBe("Tidy");
  expect(() =>
    packagedProject(project, { ...CHOICE, target: "gone" }, { ...free, targetLabel: "Game" }),
  ).toThrow("“Game” is no longer in the project");
});
