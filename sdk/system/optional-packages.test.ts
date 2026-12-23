import { afterEach, expect, test } from "bun:test";
import {
  bindOptionalPackagesHost,
  isOptionalPackage,
  type OptionalPackagesHost,
} from "../platform/optional-packages.ts";
import {
  hasOptionalPackages,
  installQuestion,
  listed,
  missingPackages,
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
