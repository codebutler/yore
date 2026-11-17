import { requiredProperty } from "../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  EditorState,
  EditorSelection,
  defaultKeymap,
} from "../../../vendor/codemirror/codemirror.mjs";
import { TextEditingSession } from "./text-editing.ts";

// The unchanged former browser engine is a comparison oracle, never the
// production editing owner. These three commands require no DOM geometry.
test("shared macOS split, transpose and line selection match the former browser commands", () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const document of ["", "abc", "ab\ncd\n", "a👩🏽‍💻b\néxy", "\n\nabc"]) {
    const offsets = [...segmenter.segment(document)].map((segment) => segment.index);
    offsets.push(document.length);
    for (const key of ["o", "t", "l"]) {
      const command = requiredFixtureValue(
        requiredFixtureValue(
          defaultKeymap.find((binding) => binding.mac === `Ctrl-${key}`),
          "shared macOS split, transpose and line selection match the former browser commands requires defaultKeymap.find((binding) => binding.mac === `Ctrl-${key}`)",
        ).run,
        "shared macOS split, transpose and line selection match the former browser commands requires defaultKeymap.find((binding) => binding.mac === `Ctrl-${key}`)!.run",
      );
      for (const readOnly of [false, true])
        for (const anchor of offsets)
          for (const focus of offsets) {
            let state = EditorState.create({
              doc: document,
              selection: EditorSelection.single(anchor, focus),
              extensions: [EditorState.readOnly.of(readOnly)],
            });
            // Pure command target: no view emulation or synthetic DOM geometry.
            command({
              state,
              dispatch: (transaction: { state: typeof state }) => {
                state = transaction.state;
              },
            });
            const session = new TextEditingSession(document);
            try {
              session.apply({ input: { type: "select", anchor, focus } }, readOnly, { code: true });
              const result = session.apply(
                {
                  input: {
                    type: "key",
                    key,
                    platform: "mac",
                    modifiers: { ctrl: true, meta: false, alt: false, shift: false },
                  },
                },
                readOnly,
                { code: true },
              );
              expect({ document: result.document, selection: result.state.selection }).toEqual({
                document: state.doc.toString(),
                selection: {
                  anchor: state.selection.main.anchor,
                  focus: state.selection.main.head,
                },
              });
            } finally {
              session.dispose();
            }
          }
    }
  }
});

test("shared macOS commands preserve multiple selections and primary range like the former browser", () => {
  const document = "abcd\nefgh\nijkl";
  for (const key of ["o", "t", "l"])
    for (const positions of [
      [1, 6],
      [1, 2],
      [0, 5, 10],
      [4, 9, 14],
    ]) {
      const ranges = positions.map((offset) => ({ anchor: offset, focus: offset }));
      let state = EditorState.create({
        doc: document,
        extensions: [EditorState.allowMultipleSelections.of(true)],
        selection: EditorSelection.create(
          positions.map((offset) => EditorSelection.cursor(offset)),
          positions.length - 1,
        ),
      });
      requiredProperty(
        requiredFixtureValue(
          defaultKeymap.find((binding) => binding.mac === `Ctrl-${key}`),
          "shared macOS commands preserve multiple selections and primary range like the former browser requires defaultKeymap.find((binding) => binding.mac === `Ctrl-${key}`)",
        ),
        "run",
        "shared macOS commands preserve multiple selections and primary range like the former browser requires stable method run",
      ).run({
        state,
        dispatch: (transaction: { state: typeof state }) => {
          state = transaction.state;
        },
      });
      const session = new TextEditingSession(document);
      try {
        session.apply(
          { input: { type: "select-ranges", ranges, primary: ranges.length - 1 } },
          false,
          { code: true },
        );
        const result = session.apply(
          {
            input: {
              type: "key",
              key,
              platform: "mac",
              modifiers: { ctrl: true, meta: false, alt: false, shift: false },
            },
          },
          false,
          { code: true },
        );
        expect({
          document: result.document,
          ranges: result.selections,
          primary: result.primarySelection,
        }).toEqual({
          document: state.doc.toString(),
          ranges: state.selection.ranges.map((range) => ({
            anchor: range.anchor,
            focus: range.head,
          })),
          primary: state.selection.mainIndex,
        });
      } finally {
        session.dispose();
      }
    }
});
