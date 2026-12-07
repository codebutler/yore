import { expect, test } from "bun:test";
import { z } from "../../../vendor/zod/zod.mjs";
import { verb } from "./verb.ts";

test("verb() preserves input/output schemas and infers handler types from Zod", async () => {
  const add = verb(
    z.object({ a: z.number(), b: z.number().default(1) }),
    z.object({ sum: z.number() }),
    ({ a, b }) => Promise.resolve({ sum: a + b }),
  );
  const parsed = add.input.safeParse({ a: 2 });
  expect(parsed.success).toBe(true);
  if (!parsed.success) throw new Error("expected valid input");
  const out = await add.run(parsed.data);
  expect(out).toEqual({ sum: 3 });
  expect(add.output.safeParse(out)).toEqual({ success: true, data: { sum: 3 } });
});

test("verb() accepts z.void() output schemas for side-effect-only verbs", async () => {
  let called = false;
  const ping = verb(z.object({}), z.void(), () => {
    called = true;
  });
  await ping.run({});
  expect(called).toBe(true);
  expect(ping.output.safeParse(undefined)).toEqual({ success: true, data: undefined });
});
