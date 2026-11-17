import { rejects } from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { createAskLedger, type FiredBlock } from "./ask-ledger.ts";
import type { JsonValue } from "../../std/json-value.ts";
import type { PendingAsk } from "../../system/program/internal/program.ts";

/** An ask whose test decides when it is answered or given up on. */
function pendingAsk() {
  let resolve!: (v: JsonValue) => void;
  let reject!: (e: Error) => void;
  let done = false;
  const answer = new Promise<JsonValue>((res, rej) => {
    resolve = (v) => {
      if (!done) {
        done = true;
        res(v);
      }
    };
    reject = (e) => {
      if (!done) {
        done = true;
        rej(e);
      }
    };
  });
  answer.catch(() => {});
  const pending: PendingAsk = {
    answer,
    abandon: (e) => {
      reject(e);
    },
  };
  return {
    pending,
    answer: (v: JsonValue) => {
      resolve(v);
    },
  };
}

/** A ledger over a fake bindings' fires: `fire(block)` is what asking does. */
function ledger() {
  let last: FiredBlock | null = null;
  let serial = 0;
  const asks = createAskLedger(() => last);
  const ask = (block: number | null) => {
    const made = pendingAsk();
    const answer = asks.track(() => {
      if (block !== null) last = { block, serial: ++serial, run: serial };
      return made.pending;
    });
    return { answer, reply: made.answer, run: serial };
  };
  return { asks, ask };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the ask ledger", () => {
  test("a failed block rejects its own ask with its own error", async () => {
    const { asks, ask } = ledger();
    const a = ask(1);
    const b = ask(2);
    asks.settled(b.run, "verb boom");
    {
      expect(b.answer).rejects.toThrow("verb boom");
      await Promise.resolve();
    }
    a.reply("ok");
    expect(await a.answer).toBe("ok");
  });

  test("a block that finished without answering: did not answer", async () => {
    const { asks, ask } = ledger();
    const a = ask(1);
    asks.settled(a.run, null);
    {
      expect(a.answer).rejects.toThrow("The app did not answer.");
      await Promise.resolve();
    }
  });

  test("an ask answered early leaves the ledger, so the block's next call settles its own ask", async () => {
    const { asks, ask } = ledger();
    // An early handler answers before its settlement notification. Its
    // answered ask must not remain for the handler's next invocation.
    const early = ask(1);
    early.reply("first");
    expect(await early.answer).toBe("first");
    await tick();
    expect(asks.open(1)).toBe(0);
    // The same handler block's next call fails: its OWN ask gets the error.
    const next = ask(1);
    asks.settled(next.run, "second failed");
    {
      expect(next.answer).rejects.toThrow("second failed");
      await Promise.resolve();
    }
  });

  test("an early failure is routed like any other", async () => {
    const { asks, ask } = ledger();
    const early = ask(3);
    asks.settled(early.run, "early boom");
    {
      expect(early.answer).rejects.toThrow("early boom");
      await Promise.resolve();
    }
    expect(asks.open(3)).toBe(0);
  });

  test("an ask that fired no block is not tracked", async () => {
    const { asks, ask } = ledger();
    const a = ask(null);
    expect(asks.open(1)).toBe(0);
    asks.settled(1, "x");
    a.reply(7);
    expect(await a.answer).toBe(7);
  });
});

test("a nested invocation of the same handler settles only its own ask", async () => {
  const { asks, ask } = ledger();
  const outer = ask(7);
  const inner = ask(7);
  const outcomes: string[] = [];
  void outer.answer.catch(() => outcomes.push("outer failed"));
  void inner.answer.catch(() => outcomes.push("inner failed"));
  asks.settled(inner.run, "inner failed");
  await Promise.resolve();
  expect(outcomes).toEqual(["inner failed"]);
  expect(asks.open(7)).toBe(1);
  await rejects(inner.answer, /inner failed/);
  outer.reply("later outer answer");
  expect(await outer.answer).toBe("later outer answer");
});
