// The compatible bindings a connect drag offers (F16 § 8.5).

import { describe, expect, test } from "bun:test";
import { connectCandidates, type ConnectMember, type ConnectRow } from "./connect.ts";

const cls = (name: string, ...args: Parameters<typeof arg>[0][]) =>
  args.length
    ? { kind: "class" as const, name, args: args.map(arg) }
    : { kind: "class" as const, name };
const arg = (name: string) => ({ kind: "class" as const, name });
const STRING = cls("String");
const NUM = cls("Num");
const BOOL = cls("Bool");

const labelRows: ConnectRow[] = [
  { key: "name", label: "(Name)", kind: "text", linkable: false, type: STRING },
  { key: "text", label: "Text", kind: "text", linkable: false, type: STRING },
  { key: "visible", label: "Visible", kind: "boolean", linkable: false, type: BOOL },
  { key: "font", label: "Font", kind: "font", linkable: false, type: null },
];
const inputRows: ConnectRow[] = [
  { key: "text", label: "Text", kind: "text", linkable: true, type: STRING },
  { key: "enabled", label: "Enabled", kind: "boolean", linkable: false, type: BOOL },
];

describe("connectCandidates", () => {
  test("a Store chip on a Label: count as text, state and selection fields by type", () => {
    const store: ConnectMember[] = [
      { name: "count", type: NUM },
      { name: "items", type: cls("Computed", "List") },
      { name: "state", type: cls("Computed", "String") },
      { name: "valid", type: cls("Computed", "Bool") },
    ];
    const rows = connectCandidates("todos", store, labelRows);
    expect(rows.map((c) => c.label)).toEqual([
      "Text ← todos.state",
      "Visible ← todos.valid",
      'Text ← "%(todos.count)"',
      'Text ← "%(todos.items)"',
      'Text ← "%(todos.valid)"',
    ]);
    // (Name) and a Font row never bind.
    expect(rows.some((c) => c.key === "name" || c.key === "font")).toBe(false);
  });

  test("a text cell on an Input ranks the two-way row first (decision 11); on a Label it is one-way", () => {
    const cell: ConnectMember[] = [{ name: "", type: cls("Signal", "String") }];
    expect(connectCandidates("name", cell, inputRows, { targetIsInput: true })[0]).toEqual({
      key: "text",
      label: "Text ↔ name",
      formula: "name",
      twoWay: true,
    });
    expect(connectCandidates("name", cell, labelRows)[0]).toEqual({
      key: "text",
      label: "Text ← name",
      formula: "name",
      twoWay: false,
    });
  });

  test("a same-named member wins: a control's text onto another's Text (a widget's text may be a Run too)", () => {
    const control: ConnectMember[] = [
      { name: "enabled", type: BOOL },
      { name: "text", type: { kind: "union", of: [STRING, cls("Run"), cls("List", "String")] } },
      { name: "visible", type: BOOL },
    ];
    const rows = connectCandidates("nameBox", control, labelRows);
    expect(rows[0].label).toBe("Text ← nameBox.text");
    expect(rows[1].label).toBe("Visible ← nameBox.visible");
  });

  test("a list-shaped chip on a Repeater ranks Items first; Selected takes a cell", () => {
    const repeater: ConnectRow[] = [
      {
        key: "items",
        label: "Items",
        kind: "formula",
        linkable: false,
        expects: "list",
        type: null,
      },
      {
        key: "selected",
        label: "Selected",
        kind: "formula",
        linkable: true,
        expects: "cell",
        type: null,
      },
      { key: "visible", label: "Visible", kind: "boolean", linkable: false, type: BOOL },
    ];
    const list = connectCandidates("todos", [{ name: "", type: cls("Signal", "List") }], repeater);
    expect(list[0].label).toBe("Items ← todos");
    const store = connectCandidates(
      "contacts",
      [
        { name: "items", type: cls("Computed", "List") },
        { name: "selection", type: cls("Signal", "Contact") },
        { name: "count", type: NUM },
      ],
      repeater,
    );
    expect(store.map((c) => c.label)).toEqual([
      "Items ← contacts.items",
      "Selected ← contacts.selection",
    ]);
  });

  test("nothing fits: no rows; the cap holds", () => {
    expect(connectCandidates("x", [{ name: "", type: cls("Timer") }], labelRows)).toEqual([]);
    const many: ConnectRow[] = Array.from({ length: 12 }, (_, i) => ({
      key: `t${String(i)}`,
      label: `T${String(i)}`,
      kind: "text",
      linkable: false,
      type: STRING,
    }));
    expect(
      connectCandidates("s", [{ name: "", type: cls("Signal", "String") }], many),
    ).toHaveLength(8);
  });
});
