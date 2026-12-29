import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GreetdError, type GreetdStep } from "../../../sdk/platform/native/linux/greetd.ts";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import { recordingEnvironment } from "../../../sdk/gui/test-environment.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { YORE } from "./desktops.ts";
import { createGreeter, type GreeterChoices } from "./greeter.ts";
import { openLoginView } from "./view.ts";

const settle = () => Bun.sleep(2);

// The clock over the rows reads whether the user has twelve hours.
let releaseStorage = () => {};
beforeEach(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterEach(() => {
  releaseStorage();
});

type Shown = ReturnType<typeof recordingEnvironment>["renderer"]["mounts"][number];

function pressOk({ renderer }: ReturnType<typeof recordingEnvironment>) {
  const find = (at: Shown["root"]): number | null =>
    at.kind === "button" && JSON.stringify(at).includes('"OK"')
      ? at.id
      : at.children.reduce<number | null>((found, child) => found ?? find(child), null);
  for (const { root, inputs } of renderer.mounts) {
    const id = find(root);
    if (id === null) continue;
    inputs.event({
      type: "press",
      id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    return;
  }
  throw new Error("There is no OK");
}

test("one who was refused before a question can try again, however many there are", async () => {
  for (const names of [["ada"], ["ada", "eve"], []]) {
    const folder = mkdtempSync(join(tmpdir(), "yore-login-view-"));
    writeFileSync(join(folder, "choices.json"), '{"user":"ada"}');
    const created: string[] = [];
    const host = recordingEnvironment(800);
    try {
      const greeter = createGreeter({
        greetd: {
          create(user): Promise<GreetdStep> {
            created.push(user);
            return created.length === 1
              ? Promise.reject(new GreetdError("AUTH_ERR", true))
              : Promise.resolve({ kind: "question", text: "Password: ", secret: true });
          },
          answer: () => Promise.reject(new Error("nothing is answered")),
          start: () => Promise.reject(new Error("nothing is started")),
          cancel: () => Promise.resolve(),
          close() {},
        },
        run: folder,
        memory: join(folder, "choices.json"),
        choices: signal<GreeterChoices>({
          users: names.map((name) => ({ name, label: name })),
          desktops: [YORE],
          layouts: [],
          actions: [],
        }),
        keyboard: { layout: "", variant: "" },
        typeBy() {},
        capsLock: signal(false),
        act: () => Promise.resolve(),
        end() {},
      });
      const close = openLoginView(host.environment, greeter);
      const { login } = greeter;
      if (names.length) await settle();
      else login.choose("ada");
      await settle();
      expect(login.state.get()).toMatchObject({ stage: "nobody", user: null });
      // The list has nobody in it then, and can be used.
      if (names.length > 1) login.choose("eve");
      else pressOk(host);
      await settle();
      expect([names, created.length, login.state.get().stage]).toEqual([names, 2, "question"]);
      close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

test("where one user is listed another name can be typed, and gets no answer meant for the first", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-login-view-"));
  const created: string[] = [];
  const answered: (string | null)[] = [];
  const host = recordingEnvironment(800);
  const field = (label: "User name" | "Password") => {
    const find = (at: Shown["root"]): Shown["root"] | null =>
      at.kind === "text-field" &&
      (at.state.control.inputType === "password") === (label === "Password")
        ? at
        : at.children.reduce<Shown["root"] | null>((found, child) => found ?? find(child), null);
    for (const mount of host.renderer.mounts) {
      const found = find(mount.root);
      if (found) return { mount, id: found.id };
    }
    throw new Error(`There is no ${label}`);
  };
  const focus = (label: "User name" | "Password", focused: boolean) => {
    const { mount, id } = field(label);
    mount.inputs.event({ type: "focus", id, focused });
  };
  const type = (label: "User name" | "Password", value: string) => {
    const { mount, id } = field(label);
    mount.inputs.event({ type: "input", id, value });
  };
  try {
    const greeter = createGreeter({
      greetd: {
        create(user): Promise<GreetdStep> {
          created.push(user);
          return Promise.resolve({ kind: "question", text: "Password: ", secret: true });
        },
        answer(text) {
          answered.push(text);
          return Promise.reject(new GreetdError("AUTH_ERR", true));
        },
        start: () => Promise.reject(new Error("nothing is started")),
        cancel: () => Promise.resolve(),
        close() {},
      },
      run: folder,
      memory: join(folder, "choices.json"),
      choices: signal<GreeterChoices>({
        users: [{ name: "ada", label: "ada" }],
        desktops: [YORE],
        layouts: [],
        actions: [],
      }),
      keyboard: { layout: "", variant: "" },
      typeBy() {},
      capsLock: signal(false),
      act: () => Promise.resolve(),
      end() {},
    });
    const close = openLoginView(host.environment, greeter);
    await settle();
    expect(created).toEqual(["ada"]);
    // Nothing is changed: nothing is asked again.
    focus("User name", true);
    focus("User name", false);
    // The password is typed first, then the name.
    type("Password", "secret");
    type("User name", "eve");
    pressOk(host);
    await settle();
    expect(created).toEqual(["ada", "eve"]);
    expect(answered).toEqual([]);
    focus("User name", true);
    type("User name", "bob");
    focus("User name", false);
    await settle();
    expect(created).toEqual(["ada", "eve", "bob"]);
    // Emptied, it is the last name again, and nobody is given the answer.
    focus("User name", true);
    type("User name", "");
    type("Password", "secret");
    pressOk(host);
    focus("User name", false);
    await settle();
    expect([created.length, answered.length]).toEqual([3, 0]);
    type("Password", "secret");
    pressOk(host);
    await settle();
    expect(answered).toEqual(["secret"]);
    close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
