import { afterEach, expect, test } from "bun:test";
import {
  bindOptionalPackagesHost,
  isOptionalPackage,
  OPTIONAL_PACKAGES,
  type OptionalPackagesHost,
} from "../platform/optional-packages.ts";
import {
  hasOptionalPackages,
  installQuestion,
  listed,
  missingPackages,
  notPublished,
  wantPackages,
} from "./optional-packages.ts";

let unbind = () => {};
afterEach(() => {
  unbind();
  unbind = () => {};
});

const bind = (missing: OptionalPackagesHost["missing"]) => {
  unbind = bindOptionalPackagesHost({
    missing,
    isOld: () => false,
    plan: () => Promise.reject(new Error("Nobody asked what it takes")),
    install: () => Promise.reject(new Error("Nobody asked for it")),
  });
};

test("where apps bring all they need there is nothing to ask for", () => {
  expect(hasOptionalPackages()).toBe(false);
  expect(() => missingPackages(["dosbox"])).toThrow("cannot be installed from here");
});

test("what is there is not asked about", async () => {
  bind(() => []);
  expect(await wantPackages(["dosbox"], { purpose: "" })).toBe(true);
});

test("only what is on the list can be asked for", () => {
  expect(isOptionalPackage("dosbox")).toBe(true);
  expect(isOptionalPackage("toString")).toBe(false);
  expect(isOptionalPackage("--overwrite=*")).toBe(false);
});

test("the question says what is missing, what for, and what it takes", () => {
  const packages = [
    { name: "dosbox", version: "1-1", from: null, size: 1_000_000 },
    { name: "sdl", version: "1-1", from: null, size: 1_000_000 },
  ];
  const said = installQuestion(["DOSBox"], "DOS programs run in it.", { state: "ready", packages });
  expect(said).toStartWith("DOSBox is not installed on this computer. DOS programs run in it.");
  expect(said).toContain("2 packages");
  expect(installQuestion(["A", "B"], "", { state: "with-update" })).toContain("every update");
  expect(installQuestion(["a newer Bubblewrap"], "", { state: "with-update" })).toStartWith(
    "A newer Bubblewrap is not installed on this computer.",
  );
  expect(listed(["A", "B", "C"])).toBe("A, B and C");
});

test("what no repository has is not offered", () => {
  expect(notPublished(["Wine"], "Windows programs run in it.")).toBe(
    "Wine is not installed. Windows programs run in it.\n\nNot published for this kind of computer yet: the software repositories it uses do not have it.",
  );
});

test("Yore's package names all that an app offers, each once", async () => {
  const text = await Bun.file(new URL("../../packaging/arch/PKGBUILD", import.meta.url)).text();
  const names = (list: string) =>
    (text.split(`\n${list}=(\n`)[1]?.split("\n)")[0] ?? "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .map(
        (line) =>
          line
            .trim()
            .replace(/^'/, "")
            .split(/[:'<>=]/)[0],
      );
  const named = [...names("depends"), ...names("optdepends")];
  for (const name of Object.keys(OPTIONAL_PACKAGES)) {
    expect(named.filter((each) => each === name)).toEqual([name]);
  }
});
