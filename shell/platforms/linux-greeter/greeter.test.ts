import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Greetd } from "../../../sdk/platform/native/linux/greetd.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { YORE } from "./desktops.ts";
import { createGreeter, parseRemembered, type GreeterChoices } from "./greeter.ts";

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});
const PLASMA = { id: "plasma", name: "Plasma", command: ["startplasma"], names: ["KDE"] };

function screen(folder = mkdtempSync(join(tmpdir(), "yore-login-")), gone = false) {
  made.push(folder);
  const said: string[] = [];
  const ready = () => Promise.resolve({ kind: "ready" as const });
  const greetd: Greetd = {
    create: () => (gone ? Promise.reject(new Error("greetd is gone")) : ready()),
    answer: ready,
    start(command, environment) {
      said.push([...command, ...environment.slice(2)].join(" "));
      return Promise.resolve();
    },
    cancel: () => Promise.resolve(),
    close() {},
  };
  const greeter = createGreeter({
    greetd,
    run: folder,
    memory: join(folder, "state/choices.json"),
    choices: signal<GreeterChoices>({
      users: [{ name: "ada", label: "Ada", uid: 1000 }],
      desktops: [YORE, PLASMA],
      layouts: [
        { layout: "de", variant: "nodeadkeys", name: "German (no dead keys)" },
        { layout: "bad", variant: "", name: "Bad" },
      ],
      actions: [],
    }),
    keyboard: { layout: "us", variant: "", options: "ctrl:nocaps" },
    typeBy({ layout }) {
      if (layout === "bad") throw new Error("There is no such layout");
      said.push(`types ${layout}`);
    },
    capsLock: signal(false),
    act: () => Promise.resolve(),
    end: (how) => said.push(existsSync(join(folder, "started")) ? `${how}, as the file says` : how),
  });
  return { folder, greeter, said };
}

test("the script is told that a session starts, and who and what is remembered", async () => {
  const first = screen();
  expect(first.greeter.desktopOf("ada")).toBe(YORE);
  first.greeter.setDesktop("ada", "plasma");
  first.greeter.login.choose("ada");
  await Bun.sleep(2);
  expect(first.said).toEqual(["startplasma XDG_CURRENT_DESKTOP=KDE", "started, as the file says"]);
  const second = screen(first.folder);
  expect(second.greeter.lastUser).toBe("ada");
  const kept = parseRemembered(readFileSync(join(first.folder, "state/choices.json"), "utf8"));
  expect(kept.uid).toBe(1000);
  expect(second.greeter.desktopOf("ada")).toBe(PLASMA);
  // One that is no longer installed is not started.
  writeFileSync(join(first.folder, "state/choices.json"), '{"desktops":{"ada":"gone","b":1}}');
  expect(screen(first.folder).greeter.desktopOf("ada")).toBe(YORE);
  expect(parseRemembered("{")).toEqual({ user: null, uid: null, desktops: {} });
  expect(parseRemembered('{"user":"ada","uid":-1}').uid).toBe(null);
});

test("another keyboard types at once, and goes on into the session", async () => {
  const first = screen();
  // One that is not on the computer would leave no login screen.
  expect(() => {
    first.greeter.setKeyboard({ layout: "bad", variant: "" });
  }).toThrow("no such layout");
  expect(first.greeter.keyboard.get().layout).toBe("us");
  expect(existsSync(join(first.folder, "keyboard"))).toBe(false);
  for (const layout of ["de\n; reboot", "xx"])
    expect(() => {
      first.greeter.setKeyboard({ layout, variant: "" });
    }).toThrow("no keyboard layout");
  first.greeter.setKeyboard({ layout: "de", variant: "nodeadkeys" });
  expect(first.said).toEqual(["types de"]);
  expect(first.greeter.keyboard.get()).toEqual({ layout: "de", variant: "nodeadkeys" });
  expect(readFileSync(join(first.folder, "keyboard"), "utf8")).toBe("de\nnodeadkeys\n");
  first.greeter.login.choose("ada");
  await Bun.sleep(2);
  expect(first.said[1]).toBe(
    "yore-session XDG_CURRENT_DESKTOP=Yore XKB_DEFAULT_LAYOUT=de XKB_DEFAULT_VARIANT=nodeadkeys XKB_DEFAULT_OPTIONS=ctrl:nocaps",
  );
});

test("a name nobody was let in by is kept nowhere: it may be a password", () => {
  const first = screen();
  first.greeter.login.choose("sesame");
  first.greeter.setDesktop("sesame", "plasma");
  expect(first.greeter.desktopOf("sesame")).toBe(PLASMA);
  expect(existsSync(join(first.folder, "state/choices.json"))).toBe(false);
  expect(screen(first.folder).greeter.lastUser).toBe(null);
});

test("with greetd gone it is a fault, told once", async () => {
  const { greeter, said, folder } = screen(undefined, true);
  greeter.login.choose("ada");
  await Bun.sleep(2);
  greeter.leaveForText();
  expect(said).toEqual(["fault"]);
  expect(existsSync(join(folder, "started"))).toBe(false);
});
