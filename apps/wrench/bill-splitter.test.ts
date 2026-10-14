// The Bill Splitter sample's Bill module, on the real Wren VM: a known
// three-person bill to the cent, 500 random bills that must split exactly,
// fixed amounts that don't add up refused, and fromJson(toJson) round trips.
// The form around it is exercised in samples.test.ts and the browser smoke.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createTestVM, type TestVM } from "../../sdk/wren/test-vm.ts";
import { wrenLiteral } from "../../sdk/wren/bindings/dispatch.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

const project = parseProject(
  readFileSync(
    new URL("../../test-fixtures/wrench/legacy-samples/bill-splitter.wrench", import.meta.url),
    "utf8",
  ),
);
const BILL = project.modules.find((m) => m.name === "Bill")!.code;

let vm: TestVM;
beforeAll(async () => {
  vm = await createTestVM({ stdlib: true, library: BILL });
});
afterAll(() => vm.dispose());

/** Run `source` in a block of its own (one VM serves every test, and its
 *  top-level variables would collide) and return what it printed; any error
 *  fails the test. */
async function run(source: string): Promise<string> {
  vm.reset();
  const rc = await vm.interpret(`{\n${source}\n}`);
  expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
  return vm.output();
}

interface Share {
  name: string;
  items: number;
  tax: number;
  tip: number;
  total: number;
}

const THREE = `var b = Bill.new()
b.addPerson("Ada")
b.addPerson("Grace")
b.addPerson("Linus")
b.addItem("Pizza", 2400, "even", null)
b.addItem("Wine", 3200, "person", [1, 0, 0])
b.addItem("Salad", 1000, "shares", [1, 2, 0])
b.addItem("Cab", 3000, "fixed", [1000, 1000, 1000])
b.setTax("percent", 8.875)
b.setTip(18, false)
`;

describe("Bill", () => {
  test("a known three-person bill, to the cent", async () => {
    const out = await run(`${THREE}System.print(JSON.stringify(b.split()))
System.print([b.subtotal, b.taxCents, b.tipCents, b.total])
System.print(b.summary)`);
    const [json, sums, ...summary] = out.trim().split("\n");
    const shares = JSON.parse(json!) as Share[];
    // Pizza 800 each; Wine 3200 Ada; Salad 333⅓ / 666⅔ → 333 / 667; Cab 1000 each.
    expect(shares.map((s) => s.items)).toEqual([5333, 2467, 1800]);
    // Tax 8.875% of 9600 = 852; tip 18% of 9600 = 1728, both by what each ate.
    expect(sums).toBe("[9600, 852, 1728, 12180]");
    expect(shares.map((s) => s.tax)).toEqual([473, 219, 160]);
    expect(shares.map((s) => s.tip)).toEqual([960, 444, 324]);
    expect(shares.map((s) => s.total)).toEqual([6766, 3130, 2284]);
    expect(summary).toEqual([
      "Ada: $67.66",
      "Grace: $31.30",
      "Linus: $22.84",
      "Items $96.00, tax $8.52, tip $17.28 (18%)",
      "Total $121.80",
    ]);
  });

  test("a tip after tax is on the items plus tax", async () => {
    const out = await run(`${THREE}b.setTip(20, true)
System.print([b.tipCents, b.total])`);
    // 20% of 9600 + 852 = 2090.4 → 2090.
    expect(out.trim()).toBe("[2090, 12542]");
  });

  test("500 random bills split to exactly their total", async () => {
    // A seeded generator, so a failure names a bill that can be run again.
    let seed = 20260923;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const bills = Array.from({ length: 500 }, () => {
      const count = int(1, 6);
      const people = Array.from({ length: count }, (_, i) => `P${i}`);
      const items = Array.from({ length: int(0, 8) }, (_, k) => {
        const cents = int(0, 25000);
        const mode = ["person", "even", "shares", "fixed"][int(0, 3)]!;
        let parts: number[];
        if (mode === "person") parts = people.map((_, i) => (i === int(0, count - 1) ? 1 : 0));
        else if (mode === "even") parts = people.map(() => int(0, 1));
        else if (mode === "shares") parts = people.map(() => int(0, 4));
        else {
          // Random cuts of the amount, so the parts always add up.
          const cuts = people
            .slice(1)
            .map(() => int(0, cents))
            .sort((a, b) => a - b);
          const edges = [0, ...cuts, cents];
          parts = people.map((_, i) => edges[i + 1]! - edges[i]!);
        }
        if (mode !== "fixed" && parts.every((p) => p === 0)) parts[0] = 1;
        return { name: `I${k}`, cents, split: mode, parts };
      });
      const tax =
        rand() < 0.5
          ? { mode: "percent", value: int(0, 12000) / 1000 }
          : { mode: "amount", value: int(0, 3000) };
      const tip = { percent: int(0, 30), afterTax: rand() < 0.5 };
      return { people, items, tax, tip };
    });
    // Each bill is built through Bill's own API rather than handed over as
    // JSON: the stdlib's JSON is pure Wren, and parsing 200 KB of it cost
    // four times what the splitting does (7.3 s on CI's xs runner, #1098).
    // Shares print as Wren lists of whole numbers, which read back as JSON.
    const build = (bill: (typeof bills)[number]) =>
      [
        "b = Bill.new()",
        ...bill.people.map((p) => `b.addPerson("${p}")`),
        ...bill.items.map(
          (i) => `b.addItem("${i.name}", ${i.cents}, "${i.split}", [${i.parts.join(", ")}])`,
        ),
        `b.setTax("${bill.tax.mode}", ${bill.tax.value})`,
        `b.setTip(${bill.tip.percent}, ${bill.tip.afterTax})`,
        'System.print([b.subtotal, b.taxCents, b.tipCents, b.total, b.split().map {|s| [s["items"], s["tax"], s["tip"], s["total"]] }.toList])',
      ].join("\n");
    const out = await run(`var b = null\n${bills.map(build).join("\n")}`);
    const lines = out.trim().split("\n");
    expect(lines).toHaveLength(500);
    lines.forEach((line, n) => {
      const [subtotal, tax, tip, total, rows] = JSON.parse(line) as [
        number,
        number,
        number,
        number,
        number[][],
      ];
      const shares = rows.map(([items, tax, tip, total]) => ({ items, tax, tip, total }));
      const sum = (key: keyof (typeof shares)[number]) =>
        shares.reduce((acc, s) => acc + s[key]!, 0);
      const bill = bills[n]!;
      const at = `bill ${n}`;
      expect([at, sum("items"), sum("tax"), sum("tip"), sum("total")]).toEqual([
        at,
        subtotal,
        tax,
        tip,
        total,
      ]);
      expect([at, subtotal + tax + tip]).toEqual([at, total]);
      expect([at, subtotal]).toEqual([at, bill.items.reduce((acc, i) => acc + i.cents, 0)]);
      for (const s of shares) {
        expect(Number.isInteger(s.total) && s.total >= 0).toBe(true);
        expect(s.items + s.tax + s.tip).toBe(s.total);
      }
      // Each person's items are within one cent per item of their exact share.
      bill.people.forEach((_, i) => {
        let exact = 0;
        for (const item of bill.items) {
          const weight = item.parts.reduce((a, b) => a + b, 0);
          exact += (item.cents * item.parts[i]!) / weight;
        }
        expect(Math.abs(shares[i]!.items - exact)).toBeLessThanOrEqual(bill.items.length);
      });
    });
    // 500 bills through the VM is the point: 0.43 s on a 2-CPU replica, up to
    // 6.4 s with eight busy loops beside it (CI shares its CPUs, #1098).
  }, 15_000);

  test("fixed amounts that don't add up are refused, by name", async () => {
    vm.reset();
    const rc = await vm.interpret(`{
  var b = Bill.new()
  b.addPerson("Ada")
  b.addPerson("Grace")
  b.addItem("Wine", 3200, "fixed", [1000, 1000])
}`);
    expect(rc).toBe(2);
    expect(vm.errors()[0]!.message).toBe("Fixed amounts for Wine add up to $20.00, not $32.00.");
    // …and so is a saved bill carrying such an item.
    const bad = JSON.stringify({
      people: ["Ada", "Grace"],
      items: [{ name: "Wine", cents: 3200, split: "fixed", parts: [3000, 100] }],
    });
    const out = await run(`var f = Fiber.new { Bill.fromJson(${wrenLiteral(bad)}) }
f.try()
System.print(f.error)`);
    expect(out.trim()).toBe("Fixed amounts for Wine add up to $31.00, not $32.00.");
  });

  test("other refusals: nobody paying, a person who still owes, bad amounts", async () => {
    const out = await run(`var tries = [
  Fn.new {
    var b = Bill.new()
    b.addPerson("Ada")
    b.addItem("Tea", 300, "shares", [0])
  },
  Fn.new {
    var b = Bill.new()
    b.addPerson("Ada")
    b.addPerson("Grace")
    b.addItem("Tea", 300, "person", [0, 1])
    b.removePerson(1)
  },
  Fn.new { Bill.new().addPerson("  ") },
  Fn.new { Bill.new().split() }
]
for (fn in tries) {
  var f = Fiber.new(fn)
  f.try()
  System.print(f.error)
}
System.print([Bill.cents("12.5"), Bill.cents("$3"), Bill.cents(".05"), Bill.cents("1.234"), Bill.cents("-2"), Bill.cents("x")])
System.print([Bill.money(5), Bill.money(1234), Bill.money(100000)])`);
    expect(out.trim().split("\n")).toEqual([
      "Nobody is paying for Tea.",
      "Grace still has part of Tea. Change or remove it first.",
      "A person needs a name.",
      "Add the people who are paying.",
      "[1250, 300, 5, null, null, null]",
      "[$0.05, $12.34, $1000.00]",
    ]);
  });

  test("an even share spreads to someone added later, and shrinks when they go", async () => {
    const out = await run(`var b = Bill.new()
b.addPerson("Ada")
b.addItem("Pizza", 3000, "even", null)
b.addPerson("Grace")
System.print(b.split().map {|s| s["items"] }.toList)
b.removePerson(0)
System.print(b.split().map {|s| s["items"] }.toList)`);
    expect(out.trim().split("\n")).toEqual(["[1500, 1500]", "[3000]"]);
  });

  test("fromJson(toJson) round trips", async () => {
    const out = await run(`${THREE}b.setTax("amount", 450)
b.setTip(22.5, true)
var c = Bill.fromJson(b.toJson)
System.print(c.toJson == b.toJson)
System.print(JSON.stringify(c.split()) == JSON.stringify(b.split()))
System.print(c.tax["mode"])
var f = Fiber.new { Bill.fromJson("[1, 2]") }
f.try()
System.print(f.error)`);
    expect(out.trim().split("\n")).toEqual(["true", "true", "amount", "That is not a saved bill."]);
  });
});
