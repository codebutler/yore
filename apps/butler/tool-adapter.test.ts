import { expect, test } from "bun:test";
import { z } from "../../vendor/ai/ai.mjs";
import { butlerToolSpecs, executeButlerTool, toolEchoText } from "./tool-adapter.ts";
import { TOOLS } from "./tools.ts";

test("the real catalog retains names and constrains only the generated app schema", () => {
  const specs = butlerToolSpecs(TOOLS, ["surf", "text"]);
  expect(specs.map((spec) => spec.name)).toEqual(Object.keys(TOOLS));
  const open = specs.find((spec) => spec.name === "open_app");
  expect(open?.parameters).toMatchObject({ properties: { app: { enum: ["surf", "text"] } } });
  expect(specs.every((spec) => !("$schema" in spec.parameters))).toBe(true);
  expect(
    butlerToolSpecs(TOOLS, []).find((spec) => spec.name === "open_app")?.parameters,
  ).not.toHaveProperty("properties.app.enum");
});

test("execution parses first, preserves the receiver and retains the native Promise", async () => {
  const result = Promise.resolve({ ok: true });
  const seen: unknown[] = [];
  const tool: { inputSchema: z.ZodType; execute: (input: unknown) => unknown } = {
    inputSchema: z.object({ count: z.number() }).transform((value) => {
      tool.execute = function (input) {
        seen.push(this, input);
        return result;
      };
      return { count: value.count + 1 };
    }),
    execute() {
      throw new Error("the old executor must not run after parsing changes it");
    },
  };
  const operation = executeButlerTool(tool, { count: 2, discarded: true });
  expect(operation).toBe(result);
  expect(seen[0]).toBe(tool);
  expect(seen[1]).toEqual({ count: 3 });
  expect(await operation).toEqual({ ok: true });
});

test("invalid schema, arguments and executor fail before execution", () => {
  expect(() => butlerToolSpecs({ invalid: { inputSchema: {} } }, [])).toThrow("Zod input schema");
  expect(() =>
    executeButlerTool(
      {
        inputSchema: z.object({ n: z.number() }),
        execute() {
          throw new Error("must not execute");
        },
      },
      { n: "wrong" },
    ),
  ).toThrow();
  expect(() => executeButlerTool({ inputSchema: z.object({}) }, {})).toThrow("no executor");
});

test("executor assimilation has direct await's thenable lookup and microtask ordering", async () => {
  async function trace(adapt: boolean) {
    const events: string[] = [];
    const value = {
      // oxlint-disable-next-line unicorn/no-thenable -- Exercise native await's thenable assimilation boundary.
      get then() {
        events.push("get then");
        return (resolve: (value: string) => void) => {
          events.push("then");
          resolve("done");
        };
      },
    };
    const tool = { inputSchema: z.object({}), execute: () => value };
    const operation = (async () => {
      const result: unknown = adapt ? await executeButlerTool(tool, {}) : await tool.execute();
      events.push(String(result));
    })();
    queueMicrotask(() => {
      events.push("microtask");
    });
    await operation;
    return events;
  }
  expect(await trace(true)).toEqual(await trace(false));
});

test("tool echo retains JavaScript string normalization, receiver and conversion errors", () => {
  expect([null, undefined, false, 0, "", [1, 2], {}].map(toolEchoText)).toEqual([
    "null",
    "undefined",
    "false",
    "0",
    "",
    "1,2",
    "[object Object]",
  ]);
  const seen: unknown[] = [];
  const value = {
    [Symbol.toPrimitive](hint: string) {
      seen.push(this, hint);
      return "original";
    },
  };
  expect(toolEchoText(value)).toBe("original");
  expect(seen[0]).toBe(value);
  expect(seen[1]).toBe("string");
  const failure = new Error("conversion failed");
  const throwing = {
    toString() {
      throw failure;
    },
  };
  try {
    toolEchoText(throwing);
  } catch (error) {
    expect(error).toBe(failure);
    return;
  }
  throw new Error("tool echo must retain the original conversion failure");
});

test("executor throws and rejected native results retain their original error", async () => {
  const failure = new Error("original tool failure");
  const schema = z.object({});
  try {
    const unexpected = executeButlerTool(
      {
        inputSchema: schema,
        execute() {
          throw failure;
        },
      },
      {},
    );
    await unexpected.catch(() => undefined);
    throw new Error("the synchronous executor failure must escape");
  } catch (error) {
    expect(error).toBe(failure);
  }
  const rejected = Promise.reject(failure);
  const operation = executeButlerTool({ inputSchema: schema, execute: () => rejected }, {});
  expect(operation).toBe(rejected);
  expect(await operation.catch((error: unknown) => error)).toBe(failure);
});
