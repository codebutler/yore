import { expect, test } from "bun:test";
import { RichEditingSession, type RichEditingCommand } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";

const options = { policy: wordProcessorPolicy(() => false) };
const apply = (owner: RichEditingSession, command: RichEditingCommand, readOnly = false) => {
  const before = owner.snapshot();
  return owner.apply(
    { session: before.session, baseRevision: before.state.revision, command },
    readOnly,
  );
};

test("rich session projects its tree through the existing editing protocol and shared history", () => {
  const owner = new RichEditingSession("<P>ab</P>", options);
  const selected = apply(owner, { type: "select", selection: { anchor: 2, focus: 0 } });
  expect(selected.selectionChanged).toBe(true);
  expect(selected.documentChanged).toBe(false);
  const formatted = apply(owner, {
    type: "mark",
    label: "Bold",
    mark: "bold",
    enabled: true,
    range: { from: 0, to: 2 },
  });
  expect(formatted.state.text).toBe("ab\n");
  expect(formatted.document.current.html).toBe("<p><b>ab</b></p>");
  expect(formatted.documentChanged).toBe(true);
  expect(formatted.selectionChanged).toBe(false);
  const replaced = apply(owner, {
    type: "replace",
    label: "Replace",
    range: { from: 0, to: 2 },
    content: { type: "text", text: "א👩🏽‍💻" },
  });
  expect(replaced.state.text).toBe("א👩🏽‍💻\n");
  expect(replaced.state.selection).toEqual({ anchor: 8, focus: 8 });
  expect(replaced.sequence).toBeGreaterThan(formatted.sequence);
  expect(apply(owner, { type: "undo" }).document.current).toBe(formatted.document.current);
  expect(apply(owner, { type: "undo" }).document.current.source).toBe("<P>ab</P>");
  expect(apply(owner, { type: "redo" }).document.current).toBe(formatted.document.current);
  const beforeRead = owner.snapshot();
  expect(apply(owner, { type: "read" }).sequence).toBe(beforeRead.sequence);
  expect(Object.isFrozen(beforeRead.state)).toBe(true);
});

test("a delayed command cannot target a newer revision or a replacement mounted owner", () => {
  const owner = new RichEditingSession("old", options);
  const before = owner.snapshot();
  const pending = {
    session: before.session,
    baseRevision: before.state.revision,
    command: {
      type: "replace",
      label: "Paste",
      range: { from: 0, to: 0 },
      content: { type: "text", text: "late" },
    } as const,
  };
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  expect(() => owner.apply(pending)).toThrow("stale base revision");
  expect(owner.snapshot().state.text).toBe("old");
  owner.dispose();
  owner.dispose();
  expect(owner.snapshot().ended).toBe(true);
  expect(() => owner.apply(pending)).toThrow("inactive mounted session");
  const replacement = new RichEditingSession("old", options);
  expect(() => replacement.apply(pending)).toThrow("inactive mounted session");
  expect(replacement.snapshot().document.undo).toHaveLength(0);
});

test("read-only rejects mutations and undo but permits selection and reads", () => {
  const owner = new RichEditingSession("abc", options);
  for (const command of [
    {
      type: "replace",
      label: "Insert",
      range: { from: 0, to: 0 },
      content: { type: "text", text: "x" },
    },
    { type: "mark", label: "Bold", mark: "bold", enabled: true, range: { from: 0, to: 1 } },
    { type: "undo" },
    { type: "redo" },
  ] as const)
    expect(() => apply(owner, command, true)).toThrow("read only");
  expect(
    apply(owner, { type: "select", selection: { anchor: 0, focus: 3 } }, true).state.selection,
  ).toEqual({ anchor: 0, focus: 3 });
  expect(apply(owner, { type: "read" }, true).state.text).toBe("abc");
  expect(owner.snapshot().document.undo).toHaveLength(0);
});

test("policy failure during HTML insertion preserves exact failure and both owner projections", () => {
  const failure = { kind: "policy failure" };
  const owner = new RichEditingSession("abc", {
    policy: {
      ...options.policy,
      allowUrl: () => {
        throw failure;
      },
    },
  });
  const before = owner.snapshot();
  let caught: unknown;
  try {
    apply(owner, {
      type: "replace",
      label: "Paste",
      range: { from: 0, to: 0 },
      content: { type: "html", html: '<a href="https://example.test/">x</a>' },
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().state).toEqual(before.state);
  expect(owner.snapshot().sequence).toBe(before.sequence);
});
