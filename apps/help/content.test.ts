import { expect, test } from "bun:test";
import { loadMarkdown } from "./store.ts";
import {
  appIndexMarkdown,
  appsWithHelp,
  listedApps,
  scriptingRefMarkdown,
  welcomeMarkdown,
} from "./content.ts";

const FIXTURE = {
  calc: {
    label: "Calc",
    kind: "app",
    category: "accessories",
    description: "Calculator.",
    help: "/Apps/Accessories/Calc.wap",
    verbs: {
      press: { description: "Press a key.", args: { key: { type: "string" } } },
      display: { description: "Read the display.", args: {}, returns: { type: "string" } },
    },
  },
  snake: { label: "Snake", kind: "app", category: "game", description: "Eat the apples." },
  internals: { label: "Internals", kind: "app", category: "shell", description: "Hidden." },
  matrix: { label: "Matrix", kind: "wallpaper", description: "Rain." },
  droplet: { label: "Droplet", kind: "app", _dynamic: true, description: "Runtime." },
  wrap: {
    label: "Wrap",
    kind: "app",
    _dynamic: true,
    installedPath: "/Apps/Wrap.wap",
    help: "/Apps/Wrap.wap",
  },
};

test("listedApps keeps windowed apps including games, drops shell/wallpaper/dynamic", () => {
  const ids = listedApps(FIXTURE).map((a) => a.id);
  expect(ids).toEqual(["calc", "snake", "wrap"]);
});

test("appsWithHelp returns only apps declaring a help path", () => {
  const ids = appsWithHelp(FIXTURE).map((a) => a.id);
  expect(ids).toEqual(["calc", "wrap"]);
});

test("appIndexMarkdown lists each windowed app and its description", () => {
  const md = appIndexMarkdown(FIXTURE);
  expect(md).toContain("# Application Index");
  expect(md).toContain("**3**");
  expect(md).toContain("| Calc | App | Calculator. |");
  expect(md).toContain("| Snake | App | Eat the apples. |");
  expect(md).not.toContain("Matrix");
});

test("scriptingRefMarkdown documents verbs, args and returns", () => {
  const md = scriptingRefMarkdown(FIXTURE);
  expect(md).toContain("## Calc `calc`");
  expect(md).toContain("### `press(key)`");
  expect(md).toContain("| `key` | string |");
  expect(md).toContain("Returns: `string`");
});

test("scriptingRefMarkdown handles a registry with no verbs", () => {
  expect(scriptingRefMarkdown({ snake: FIXTURE.snake })).toContain("No apps declare");
});

test("welcomeMarkdown embeds the app count and nav links", () => {
  const md = welcomeMarkdown(2);
  expect(md).toContain("all 2 apps");
  expect(md).toContain("help://app-index");
  expect(md).toContain("help://scripting-ref");
});

test("legacy registry labels retain native string hints and opaque metadata", () => {
  const hints: string[] = [];
  const label = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(label);
      hints.push(hint);
      return "Zebra";
    },
  };
  const rows: unknown = Reflect.apply(listedApps, undefined, [
    { z: { kind: "app", label }, a: { kind: "app", label: "Alpha" } },
  ]);
  expect(rows).toEqual([
    { id: "a", kind: "app", label: "Alpha" },
    { id: "z", kind: "app", label },
  ]);
  expect(hints.length).toBeGreaterThan(0);
  expect(hints.every((hint) => hint === "string")).toBe(true);
});

test("nullable legacy verb and argument entries retain their placeholder rows", () => {
  const text = scriptingRefMarkdown({
    app: {
      kind: "app",
      verbs: {
        missing: null,
        partial: { args: { absent: null, empty: undefined } },
      },
    },
  });
  expect(text).toContain("### `missing()`");
  expect(text).toContain("### `partial(absent, empty)`");
  expect(text).toContain("| `absent` | any |");
  expect(text).toContain("| `empty` | any |");
});

test("the Welcome page counts the registry's apps, or gives no number", async () => {
  const welcome = (apps: Parameters<typeof loadMarkdown>[1]) =>
    loadMarkdown("welcome", apps, null, "ts");

  // The count is of the apps the Application Index lists, help page or not.
  expect(await welcome(FIXTURE)).toContain(`all ${String(listedApps(FIXTURE).length)} apps`);
  // A registry holding only Help itself does not know what is installed.
  const alone = await welcome({ help: { label: "Help", kind: "app", category: "system" } });
  expect(alone).toContain("[Application Index](help://app-index) at a glance.");
  expect(alone).not.toMatch(/all \d+ apps/);
  expect(appIndexMarkdown({ help: { label: "Help", kind: "app" } })).not.toContain("ships");
});
