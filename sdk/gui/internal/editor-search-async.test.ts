import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import { AsyncRetirement } from "../../platform/async-retirement.ts";

test("closing search cancels pending computation until explicitly reopened", async () => {
  const retirement = new AsyncRetirement();
  let callbacks = 0;
  const session = new TextEditingSession(
    "a".repeat(100) + "!",
    undefined,
    () => callbacks++,
    (p) => {
      retirement.own(p);
    },
  );
  try {
    session.apply({
      input: {
        type: "search",
        input: { action: "update", query: { text: "(a+)+$", regexp: true } },
      },
    });
    const closed = session.apply({ input: { type: "search", input: { action: "close" } } });
    expect(closed.search.pending).toBe(false);
    expect(session.apply({ input: { type: "text", text: "changed" } }).search.pending).toBe(false);
    expect(
      session.apply({ input: { type: "command", action: { type: "open-search" } } }).search.pending,
    ).toBe(true);
  } finally {
    session.dispose();
    await retirement.settled();
  }
  expect(callbacks).toBe(0);
});

test("pending find uses current results and cannot move a subsequently changed selection", async () => {
  const retirement = new AsyncRetirement();
  let ready = Promise.withResolvers<undefined>();
  const session = new TextEditingSession(
    "one two one",
    undefined,
    () => {
      ready.resolve(undefined);
    },
    (p) => {
      retirement.own(p);
    },
  );
  try {
    const pending = session.apply({
      input: { type: "search", input: { action: "update", query: { text: "two" } } },
    });
    expect(pending.search.pending).toBe(true);
    await ready.promise;
    expect(session.apply({ input: { type: "read" } }).state.selection).toEqual({
      anchor: 4,
      focus: 7,
    });
    ready = Promise.withResolvers<undefined>();
    session.apply({
      input: { type: "search", input: { action: "update", query: { text: "one" } } },
    });
    session.apply({ input: { type: "select", anchor: 2, focus: 2 } });
    await ready.promise;
    const result = session.apply({ input: { type: "read" } });
    expect(result.state.selection).toEqual({ anchor: 2, focus: 2 });
    expect(result.search.matches).toHaveLength(2);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});

test("replace cannot consume stale matches while the changed document is being searched", async () => {
  const retirement = new AsyncRetirement();
  const ready = Promise.withResolvers<undefined>();
  const session = new TextEditingSession(
    "old old",
    undefined,
    () => {
      ready.resolve(undefined);
    },
    (p) => {
      retirement.own(p);
    },
  );
  try {
    session.apply({
      input: {
        type: "search",
        input: { action: "update", query: { text: "old", replacement: "new" } },
      },
    });
    await ready.promise;
    session.apply({ input: { type: "select", anchor: 0, focus: 7 } });
    session.apply({ input: { type: "text", text: "different" } });
    const replaced = session.apply({ input: { type: "search", input: { action: "replace-all" } } });
    expect(replaced.document).toBe("different");
    expect(replaced.search.pending).toBe(true);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});
