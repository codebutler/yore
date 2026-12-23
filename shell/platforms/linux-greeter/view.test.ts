import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GreetdError, type GreetdStep } from "../../../sdk/platform/native/linux/greetd.ts";
import { recordingEnvironment } from "../../../sdk/gui/test-environment.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { YORE } from "./desktops.ts";
import { createGreeter, type GreeterChoices } from "./greeter.ts";
import { openLoginView } from "./view.ts";

const settle = () => Bun.sleep(2);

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
