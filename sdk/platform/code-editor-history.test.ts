import { expect, test } from "bun:test";
import {
  EditorState,
  history,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "../../vendor/codemirror/codemirror.mjs";
import {
  EMPTY_CODE_EDITOR_HISTORY,
  PROGRAM_EDIT_EVENT,
  codeEditorEditLabel,
  trackCodeEditorHistory,
  type CodeEditorHistory,
} from "./code-editor-history.ts";

type State = InstanceType<typeof EditorState>;
type Tr = ReturnType<State["update"]>;

// Drive a REAL CodeMirror state + history, feeding the tracker exactly what
// the editor's update listener feeds it.
function harness() {
  let state: State = EditorState.create({ doc: "", extensions: [history()] });
  let names: CodeEditorHistory = EMPTY_CODE_EDITOR_HISTORY;
  const apply = (tr: Tr, pending: string | null = null) => {
    state = tr.state;
    const direction = tr.isUserEvent("undo") ? "undo" : tr.isUserEvent("redo") ? "redo" : null;
    names = trackCodeEditorHistory(names, {
      undoDepth: undoDepth(state),
      redoDepth: redoDepth(state),
      direction,
      label: pending ?? codeEditorEditLabel((e) => tr.isUserEvent(e)) ?? "Edit",
    });
  };
  return {
    type(text: string, userEvent = "input.type") {
      const at = state.doc.length;
      apply(
        state.update({
          changes: { from: at, insert: text },
          selection: { anchor: at + text.length },
          userEvent,
        }),
      );
    },
    replaceAll(text: string, label: string) {
      apply(
        state.update({
          changes: { from: 0, to: state.doc.length, insert: text },
          userEvent: PROGRAM_EDIT_EVENT,
        }),
        label,
      );
    },
    command(cmd: typeof undo) {
      cmd({ state, dispatch: (tr: Tr) => apply(tr) });
    },
    get doc() {
      return state.doc.toString();
    },
    get names() {
      return {
        undo: names.undo.map((s) => s.label),
        redo: names.redo.map((s) => s.label),
      };
    },
  };
}

test("userEvent names: typing, paste, delete, cut", () => {
  const is = (event: string) => (e: string) => event === e || event.startsWith(e + ".");
  expect(codeEditorEditLabel(is("input.type"))).toBe("Typing");
  expect(codeEditorEditLabel(is("input.type.compose"))).toBe("Typing");
  expect(codeEditorEditLabel(is("input.paste"))).toBe("Paste");
  expect(codeEditorEditLabel(is("delete.backward"))).toBe("Delete");
  expect(codeEditorEditLabel(is("delete.cut"))).toBe("Cut");
  expect(codeEditorEditLabel(is("select"))).toBeNull();
});

test("typing coalesces into one Typing step; paste starts its own", () => {
  const h = harness();
  h.type("a");
  h.type("b");
  h.type("c");
  expect(h.names.undo).toEqual(["Typing"]);
  h.type("PASTED", "input.paste");
  expect(h.names.undo).toEqual(["Typing", "Paste"]);
});

test("names shuttle across undo and redo; a new edit truncates redo", () => {
  const h = harness();
  h.type("abc");
  h.type("XYZ", "input.paste");
  h.command(undo);
  expect(h.doc).toBe("abc");
  expect(h.names).toEqual({ undo: ["Typing"], redo: ["Paste"] });
  h.command(undo);
  expect(h.names).toEqual({ undo: [], redo: ["Typing", "Paste"] });
  h.command(redo);
  expect(h.names).toEqual({ undo: ["Typing"], redo: ["Paste"] });
  h.type("!", "delete.backward");
  expect(h.names).toEqual({ undo: ["Typing", "Delete"], redo: [] });
});

test("a program replace takes the name it was given", () => {
  const h = harness();
  h.type("draft");
  h.replaceAll("restored body", "Restore version");
  expect(h.names.undo).toEqual(["Typing", "Restore version"]);
  h.command(undo);
  expect(h.doc).toBe("draft");
});

test("steps keep their ids while they move", () => {
  let names: CodeEditorHistory = EMPTY_CODE_EDITOR_HISTORY;
  names = trackCodeEditorHistory(names, {
    undoDepth: 2,
    redoDepth: 0,
    direction: null,
    label: "Typing",
  });
  const ids = names.undo.map((s) => s.id);
  names = trackCodeEditorHistory(names, {
    undoDepth: 1,
    redoDepth: 1,
    direction: "undo",
    label: "Edit",
  });
  expect([...names.undo, ...names.redo].map((s) => s.id)).toEqual(ids);
  const same = trackCodeEditorHistory(names, {
    undoDepth: 1,
    redoDepth: 1,
    direction: null,
    label: "Typing",
  });
  expect(same).toBe(names);
});
