// A `.wrench` import names a library by its path; the bridge's
// resolveModuleFn makes it absolute, so one library is one module however
// it was written, and relative paths follow the file that wrote them.

import { afterEach, expect, test } from "bun:test";
import {
  importRoots,
  normalizePath,
  resolveLibraryPath,
  resolveModuleName,
  rootedName,
  setImportRoots,
  withImportRoots,
} from "./module-names.ts";
import { registerDesktopImportRoots } from "./import-roots.ts";
import { createTestVM } from "./test-vm.ts";

test("names resolve against the importing file; other modules are left alone", () => {
  expect(normalizePath("/Home//A/./b/../c.wrench")).toBe("/Home/A/c.wrench");
  expect(resolveLibraryPath("/Home/Apps/app.wrench", "../Lib/c.wrench")).toBe("/Home/Lib/c.wrench");
  expect(resolveModuleName("main", "Lib/c.wrench", "/Home/app.wrench")).toBe("/Home/Lib/c.wrench");
  expect(resolveModuleName("/Home/Lib/c.wrench", "u.wrench", "/Home/app.wrench")).toBe(
    "/Home/Lib/u.wrench",
  );
  expect(resolveModuleName("main", "/X/y.wrench", undefined)).toBe("/X/y.wrench");
  expect(resolveModuleName("main", "y.wrench", undefined)).toBeNull();
  expect(resolveModuleName("main", "std/json", "/Home/app.wrench")).toBeNull();
});

test("the VM loads a library by its absolute path, and a library's own imports by theirs", async () => {
  const vm = await createTestVM({
    mainPath: "/Home/Apps/app.wrench",
    modules: {
      "/Home/Lib/contacts.wrench": `import "util/names.wrench" for Names
class Contacts {
  static all { [Names.tidy("ada"), Names.tidy("grace")] }
}
`,
      "/Home/Lib/util/names.wrench": `class Names {
  static tidy(s) { s[0].bytes[0] >= 97 ? String.fromByte(s[0].bytes[0] - 32) + s[1..-1] : s }
}
`,
    },
  });
  const rc = await vm.interpret(`import "../Lib/contacts.wrench" for Contacts
import "/Home/Lib/contacts.wrench" for Contacts as Same
System.print(Contacts.all)
System.print(Same == Contacts)`);
  expect([rc, vm.errors()]).toEqual([0, []]);
  // Two spellings of one file are one module.
  expect(vm.output()).toBe("[Ada, Grace]\ntrue\n");
  // A library that is not there says which file.
  expect(await vm.interpret(`import "missing.wrench" for X`)).not.toBe(0);
  expect(JSON.stringify(vm.errors())).toContain("/Home/Apps/missing.wrench");
  await vm.dispose();
});

// The registry is per realm, and every test file shares this one.
afterEach(() => {
  registerDesktopImportRoots();
});

test("an @<root>/ import names a file under that registered root", () => {
  setImportRoots({ libraries: "/Lib/wrench/Libraries/" });
  expect(importRoots()).toEqual({ libraries: "/Lib/wrench/Libraries/" });
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/Card Table.wrench")).toBe(
    "/Lib/wrench/Libraries/Card Table.wrench",
  );
  expect(resolveModuleName("main", "@libraries/a/../b.wrench", undefined)).toBe(
    "/Lib/wrench/Libraries/b.wrench",
  );
  // From inside a library, too, and never above its root.
  expect(resolveModuleName("/X/lib.wrench", "@libraries/c.wrench", "/Home/app.wrench")).toBe(
    "/Lib/wrench/Libraries/c.wrench",
  );
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/../../etc.wrench")).toBe(
    "/Lib/wrench/Libraries/etc.wrench",
  );
  // A root given as a function is asked each time.
  let root = "/A";
  setImportRoots(() => ({ libraries: root }));
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/x.wrench")).toBe("/A/x.wrench");
  root = "/B";
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/x.wrench")).toBe("/B/x.wrench");
});

test("an import under a root nobody registered stays as written", () => {
  setImportRoots(null);
  expect(importRoots()).toEqual({});
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/x.wrench")).toBe("@libraries/x.wrench");
  expect(resolveModuleName("main", "@libraries/x.wrench", "/Home/app.wrench")).toBeNull();
  // A root whose provider cannot answer (no filesystem bound) counts as none.
  setImportRoots(() => {
    throw new Error("no filesystem");
  });
  expect(importRoots()).toEqual({});
  expect(resolveLibraryPath("/Home/app.wrench", "@libraries/x.wrench")).toBe("@libraries/x.wrench");
});

for (const thread of ["main", "worker"] as const)
  test(`a ${thread} VM loads an @libraries/ import from the registered root`, async () => {
    setImportRoots({ libraries: "/Lib/wrench/Libraries" });
    const vm = await createTestVM({
      thread,
      mainPath: "/Home/Apps/app.wrench",
      modules: {
        "/Lib/wrench/Libraries/Greeter.wrench": `class Greeter {
  static hello { "hi" }
}
`,
      },
    });
    const rc = await vm.interpret(`import "@libraries/Greeter.wrench" for Greeter
System.print(Greeter.hello)`);
    expect([rc, vm.errors()]).toEqual([0, []]);
    expect(vm.output()).toBe("hi\n");
    await vm.dispose();
  });

test("a path under a root is named under it, and resolves back under another realm's", async () => {
  await withImportRoots({ libraries: "/@libraries" }, () => {
    expect(rootedName("/@libraries/Card Table.wrench")).toBe("@libraries/Card Table.wrench");
    expect(rootedName("/Home/Lib/contacts.wrench")).toBe("/Home/Lib/contacts.wrench");
    return Promise.resolve();
  });
  setImportRoots({ libraries: "/Users/someone/Libraries" });
  expect(resolveLibraryPath("", "@libraries/Card Table.wrench")).toBe(
    "/Users/someone/Libraries/Card Table.wrench",
  );
});

test("withImportRoots gives back the roots the realm had", async () => {
  setImportRoots({ libraries: "/Mine" });
  await withImportRoots({ libraries: "/Theirs" }, () => {
    expect(resolveLibraryPath("", "@libraries/a.wrench")).toBe("/Theirs/a.wrench");
    return Promise.reject(new Error("stop")).catch(() => undefined);
  });
  expect(resolveLibraryPath("", "@libraries/a.wrench")).toBe("/Mine/a.wrench");
});
