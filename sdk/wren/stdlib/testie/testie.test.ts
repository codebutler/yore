import { z } from "zod";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { createTestVM } from "../../test-vm.ts";

const SUITE = `import "wren-testie/testie" for Testie, Expect
Testie.test("Math") {|it, skip|
  it.describe("adding") {
    it.should("add") { Expect.value(1 + 1).toEqual(2) }
    it.should("fail") { Expect.value(1 + 1).toEqual(3) }
  }
  skip.should("later") { }
}
`;

describe("wren-testie/testie", () => {
  test("with no runner bound, run() runs the suite in the VM and prints like upstream", async () => {
    const vm = await createTestVM({ stdlib: true });
    expect(await vm.interpret(SUITE)).toBe(0);
    const out = vm.output();
    expect(out).toContain("Math");
    expect(out).toContain("adding");
    expect(out).toContain("[ok] add");
    expect(out).toContain("[fail] fail");
    expect(out).toContain("[skip] later");
    expect(out).toContain("expect(received).toEqual(expected)");
    expect(out).toContain("Tests:  1 failed, 1 skipped, 1 passed, 3 total");
    await vm.dispose();
  });

  test("with a runner bound, run() hands over the plan and TestieHost_ drives each test", async () => {
    const plans: unknown[] = [];
    const expects: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": (arg) => {
          plans.push(JSON.parse(arg));
          return "driven";
        },
        "testing.expect": (arg) => void expects.push(JSON.parse(arg)),
        "testing.failure": () => JSON.stringify({ message: "boom", line: 5 }),
      },
    });
    expect(await vm.interpret(SUITE)).toBe(0);
    expect(plans).toEqual([
      {
        name: "Math",
        timeout: null,
        tests: [
          { index: 0, path: ["Math", "adding", "add"], skip: false },
          { index: 1, path: ["Math", "adding", "fail"], skip: false },
          { index: 2, path: ["Math", "later"], skip: true },
        ],
      },
    ]);
    expect(await vm.interpret("TestieHost_.run_(0, 0)", { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 1)", { library: true })).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      "expect(received).toEqual(expected)\n\nExpected: 3\nReceived: 2",
    );
    expect(expects).toEqual([{ matcher: "toEqual", expected: "3", actual: "2" }]);
    expect(await vm.interpret("TestieHost_.failed_(0, 1)", { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 2)", { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.finish_(0)", { library: true })).toBe(0);
    // The default reporter is silent under a runner: results stream from the host.
    expect(vm.output()).toBe("");
    await vm.dispose();
  });

  test('a {"timeout": ms} option reaches the plan; unknown options are ignored', async () => {
    const plans: { timeout: number | null }[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": (arg) => {
          plans.push(z.looseObject({ timeout: z.number().nullable() }).parse(JSON.parse(arg)));
          return "driven";
        },
      },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie
Testie.test("Slow", {"timeout": 12000, "colour": "blue"}) {|it| it.test("x") {} }
`),
    ).toBe(0);
    expect(plans[0].timeout).toBe(12000);
    await vm.dispose();
  });

  test("a user reporter receives upstream's call order with a String fiber.error", async () => {
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": () => "driven",
        "testing.expect": () => null,
        "testing.failure": () => JSON.stringify({ message: "msg", line: 10 }),
      },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie, Expect
class Rec {
  construct new(name) { System.print("new %(name)") }
  start(n) { System.print("start %(n)") }
  section(n) { System.print("section %(n)") }
  success(n) { System.print("success %(n)") }
  fail(n, f) { System.print("fail %(n) %(f.error is String)") }
  skip(n) { System.print("skip %(n)") }
  done() { System.print("done") }
}
var s = Testie.new("S") {|it, skip|
  it.context("c") { it.test("a") {} }
  it.test("b") { Expect.value(1).toBe(2) }
  skip.test("d") {}
}
s.reporter = Rec
s.run()
`),
    ).toBe(0);
    await vm.interpret("TestieHost_.run_(0, 0)", { library: true });
    await vm.interpret("TestieHost_.run_(0, 1)", { library: true });
    await vm.interpret("TestieHost_.failed_(0, 1)", { library: true });
    await vm.interpret("TestieHost_.run_(0, 2)", { library: true });
    await vm.interpret("TestieHost_.finish_(0)", { library: true });
    // start(n) counts skipped tests too, as upstream's run() does.
    expect(vm.output()).toBe("new S\nstart 3\nsection c\nsuccess a\nfail b true\nskip d\ndone\n");
    await vm.dispose();
  });

  test("failed_(s, t) reads the failure from the host, so any message text arrives intact", async () => {
    const message = 'Expected `%(x)` \\ "q"\nnext';
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": () => "driven",
        "testing.failure": () => JSON.stringify({ message, line: 7 }),
      },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie
class Rec {
  construct new(name) {}
  start(n) {}
  section(n) {}
  success(n) {}
  fail(n, f) { System.print("fail %(n) [%(f.error)] %(f.line)") }
  skip(n) {}
  done() {}
}
Testie.test("S", {"reporter": Rec}) {|it| it.test("a") { Fiber.abort("no") } }
`),
    ).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 0)", { library: true })).toBe(2);
    vm.reset();
    expect(await vm.interpret("TestieHost_.failed_(0, 0)", { library: true })).toBe(0);
    expect(vm.output()).toBe(`fail a [${message}] 7\n`);
    await vm.dispose();
  });

  test("an Expect failure that toAbortWith/toNotAbort catches posts no record", async () => {
    const expects: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": () => "driven",
        "testing.expect": (arg) => void expects.push(JSON.parse(arg)),
      },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie, Expect
Testie.test("S") {|it|
  it.test("a") {
    Expect.that { Expect.value(1).toEqual(2) }.toAbortWith("x")
  }
}
`),
    ).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 0)", { library: true })).toBe(2);
    // Only the outer toAbortWith (which failed) is reported.
    expect(expects).toEqual([
      {
        matcher: "toAbortWith",
        expected: "`x`",
        actual: "`expect(received).toEqual(expected)\n\nExpected: 2\nReceived: 1`",
      },
    ]);
    await vm.dispose();
  });

  test("an empty suite runs, locally and under a runner", async () => {
    const source = `import "wren-testie/testie" for Testie
Testie.test("Empty") {|it| }
`;
    const local = await createTestVM({ stdlib: true });
    expect(await local.interpret(source)).toBe(0);
    expect(local.output()).toContain("Tests:  0 passed, 0 total");
    await local.dispose();
    const plans: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": (arg) => {
          plans.push(z.looseObject({ timeout: z.number().nullable() }).parse(JSON.parse(arg)));
          return "driven";
        },
      },
    });
    expect(await vm.interpret(source)).toBe(0);
    expect(plans).toEqual([{ name: "Empty", timeout: null, tests: [] }]);
    expect(await vm.interpret("TestieHost_.finish_(0)", { library: true })).toBe(0);
    await vm.dispose();
  });

  test("TapReporter prints TAP, with the failing line from the runner", async () => {
    let failure = { message: "", line: 5 };
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": () => "driven",
        "testing.expect": () => null,
        "testing.failure": () => JSON.stringify(failure),
      },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie, Expect
import "wren-testie/reporters/tap" for TapReporter
Testie.test("T", {"reporter": TapReporter}) {|do, skip|
  do.describe("S") { do.test("one") { Expect.that(1).toEqual(1) } }
  do.test("two") { Expect.that(2 + 2).toEqual(42) }
  skip.test("three") {}
}
`),
    ).toBe(0);
    await vm.interpret("TestieHost_.run_(0, 0)", { library: true });
    expect(await vm.interpret("TestieHost_.run_(0, 1)", { library: true })).toBe(2);
    failure = {
      message: requireFixture(
        vm.errors().find((e) => e.type === 1),
        "testie.test.ts:224: expected vm.errors().find((e) => e.type === 1)",
      ).message,
      line: 5,
    };
    await vm.interpret("TestieHost_.failed_(0, 1)", { library: true });
    await vm.interpret("TestieHost_.run_(0, 2)", { library: true });
    await vm.interpret("TestieHost_.finish_(0)", { library: true });
    expect(vm.output()).toBe(
      [
        "TAP version 13",
        "1..3",
        "ok 1 S: one",
        "not ok 2 S: two",
        "# expect(received).toEqual(expected)",
        "#",
        "# Expected: 42",
        "# Received: 4",
        "#",
        "# at line 5",
        "ok 3 S: three # SKIP",
        "",
      ].join("\n"),
    );
    await vm.dispose();
  });
});
