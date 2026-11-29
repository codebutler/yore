import { required as requireFixture } from "../../std/testing/required.ts";
// A host call made while a block runs as a form's Load is inside that Load
// (load-context.ts). Which Loads a run is inside is kept per RUN: a later
// awaited run of the same block — after an earlier one ended or was
// dropped — is inside only the Loads it was itself fired in. The block
// runner posts each run's token (`[id, run]`); runs count from 1.

import { expect, test } from "bun:test";
import { bindHost, defineService, implement, method, t } from "./index.ts";
import { BLOCK, DROPPED } from "./emit-wren.ts";
import { inLoad, withLoadContext } from "../../gui/internal/load-context.ts";

const Probe = defineService("LoadProbe", {
  description: "Answers whether a host call is inside the marker's Load.",
  methods: {
    inside: method({}, t.bool, "Whether the call is inside the marker's Load."),
  },
});

function probe() {
  const marker = {};
  const bindings = bindHost([implement(Probe, { inside: () => inLoad(marker) })], {
    interpretLibrary: () => 0,
  });
  const wire = requireFixture(
    Object.keys(bindings.methods).find((k) => k.toLowerCase().endsWith("loadprobe.inside")),
    'load-owners.test.ts:24: expected Object.keys(bindings.methods).find((k) => k.toLowerCase().endsWith("loadprobe.inside"), )',
  );
  const inside = async (): Promise<boolean> =>
    JSON.parse(await bindings.methods[wire]("{}")) as boolean;
  const post = (method: string, json: string) => bindings.methods[method](json);
  /** Fire block 7 awaited, inside the marker's Load or not. */
  const fire = (inLoadOf: boolean) => {
    const run = inLoadOf
      ? withLoadContext([marker], () => bindings.fire(7, [], true))
      : bindings.fire(7, [], true);
    run.catch(() => {});
    return run;
  };
  return { bindings, inside, post, fire };
}

test("a run fired inside a Load is inside it while it runs", async () => {
  const { bindings, inside, post, fire } = probe();
  void fire(true);
  await post(BLOCK, "[7,1]");
  expect(await inside()).toBe(true);
  await post(BLOCK, "[-7,1]");
  expect(await inside()).toBe(false);
  bindings.dispose();
});

test("a later run of the same block, fired outside any Load, is not inside the earlier run's", async () => {
  const { bindings, inside, post, fire } = probe();
  void fire(true);
  void fire(false);
  await post(BLOCK, "[7,1]");
  await post(BLOCK, "[-7,1]");
  // The second run starts: it was fired outside every Load.
  await post(BLOCK, "[7,2]");
  expect(await inside()).toBe(false);
  bindings.dispose();
});

test("a dropped run takes its Load with it: the next run of that block is outside it", async () => {
  const { bindings, inside, post, fire } = probe();
  const first = fire(true);
  await post(DROPPED, "1");
  {
    expect(first).rejects.toThrow("did not run");
    await Promise.resolve();
  }
  void fire(false);
  await post(BLOCK, "[7,2]");
  expect(await inside()).toBe(false);
  bindings.dispose();
});
