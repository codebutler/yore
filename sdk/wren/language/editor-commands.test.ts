import { required as requireFixture } from "../../std/testing/required.ts";
// The Code commands every Wren editor has, and its window's one `code.*` set
// that runs on the editor in front.

import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { Box, CodeEditor, Window } from "../../gui/toolkit.ts";
import { signal } from "../../std/signal.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { createWrenLanguageService } from "./service.ts";
import { symbolSearch, wireCodeLanguage } from "./editor.ts";
import { wrenEditorPrefs } from "./editor-prefs.ts";

const UNFORMATTED = "class A {\nfoo() {}\n}\n";

function setup() {
  const host = recordingEnvironment(800);
  const sources: Record<string, string> = { a: UNFORMATTED, b: UNFORMATTED };
  const service = createWrenLanguageService({
    library: () => null,
    provider: { units: () => Object.entries(sources).map(([id, source]) => ({ id, source })) },
  });
  const window = new Window({ frame: { name: "code-commands" } });
  const box = new Box();
  window.child(box);
  // Every measurement answers with a box; an editor's text is the unformatted
  // source.
  const rect = { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 };
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure"
      ? { type: "rect", rect }
      : request.type === "code-editor" && request.action.type === "read-document"
        ? { type: "code-editor", result: { type: "string", value: UNFORMATTED } }
        : command(tree, request);
  host.environment.mount(window);
  window.setVisibility(true).activate();
  const applied: string[] = [];
  const wire = (
    unit: string,
    extra: { active?: { get(): boolean }; windowCommands?: boolean; readOnly?: boolean } = {},
  ) => {
    const editor = new CodeEditor().language("wren");
    editor.setValue(sources[unit]);
    box.child(editor);
    const language = wireCodeLanguage(editor, {
      service,
      unit,
      window,
      goTo: () => {},
      openHelp: () => {},
      applyEdits: (_edits, label) => void applied.push(`${unit}:${label}`),
      ...extra,
    });
    return { editor, language };
  };
  const focus = (editor: CodeEditor) => {
    host.renderer.mounts[0].inputs.observeFocus({ id: editor.id, focused: true });
  };
  return { host, window, service, wire, focus, applied };
}

test("a window has one set of code.* commands, run on the editor that last had the focus", () => {
  const s = setup();
  try {
    const a = s.wire("a");
    const b = s.wire("b");
    const ids = s.window
      .commands()
      .map((c) => c.id)
      .filter((id) => id.startsWith("code."));
    expect(ids).toEqual([
      "code.code-actions",
      "code.format-document",
      "code.format-selection",
      "code.go-to-file-symbol",
      "code.go-to-symbol",
      "code.semantic-colors",
      "code.parameter-hints",
      "code.type-hints",
      "code.type-checking",
    ]);
    expect(
      requireFixture(
        s.window.command("code.format-document"),
        'editor-commands.test.ts:81: expected s.window.command("code.format-document")',
      ).getGroup(),
    ).toBe("Code");
    expect(
      requireFixture(
        s.window.command("code.format-document"),
        'editor-commands.test.ts:82: expected s.window.command("code.format-document")',
      ).getShortcut(),
    ).toBe("shift+alt+f");
    // Before any focus, the first wired editor.
    requireFixture(
      s.window.command("code.format-document"),
      'editor-commands.test.ts:84: expected s.window.command("code.format-document")',
    ).run();
    s.focus(b.editor);
    requireFixture(
      s.window.command("code.format-document"),
      'editor-commands.test.ts:86: expected s.window.command("code.format-document")',
    ).run();
    s.focus(a.editor);
    requireFixture(
      s.window.command("code.format-document"),
      'editor-commands.test.ts:88: expected s.window.command("code.format-document")',
    ).run();
    expect(s.applied).toEqual(["a:Format Document", "b:Format Document", "a:Format Document"]);
    // The right-click and Code ▸ rows are the editor's own commands.
    expect(a.language.commandMenuItems().map((m) => m.getText())).toEqual([
      "Quick Fix / Refactor…",
      "Format Document",
      "Format Selection",
      "Go to Symbol in File…",
      "Go to Symbol in Project…",
      "",
      "Semantic Colors",
      "Parameter Name Hints",
      "Type Hints",
      "Type Checking",
    ]);
    // The levels are one of a set: radio dots, not check marks.
    const levels = requireFixture(
      s.window.command("code.type-checking"),
      'editor-commands.test.ts:104: expected s.window.command("code.type-checking")',
    ).getChildren();
    expect(levels.map((c) => [c.getLabel(), c.getIndicator()])).toEqual([
      ["Standard", "radio"],
      ["Strict", "radio"],
      ["Off", "radio"],
    ]);
    const typing = requireFixture(
      a.language.commandMenuItems().at(-1),
      "editor-commands.test.ts:110: expected a.language.commandMenuItems().at(-1)",
    ).items();
    expect(typing.map((m) => m.getIndicator())).toEqual(["radio", "radio", "radio"]);
  } finally {
    s.host.environment.dispose();
  }
});

test("an editor that is not active leaves the commands; a dialog's editor keeps its own", () => {
  const s = setup();
  try {
    const front = signal(false);
    s.wire("a", { active: front });
    expect(
      requireFixture(
        s.window.command("code.format-document"),
        'editor-commands.test.ts:122: expected s.window.command("code.format-document")',
      ).isEnabled(),
    ).toBe(false);
    front.set(true);
    expect(
      requireFixture(
        s.window.command("code.format-document"),
        'editor-commands.test.ts:124: expected s.window.command("code.format-document")',
      ).isEnabled(),
    ).toBe(true);
    requireFixture(
      s.window.command("code.format-document"),
      'editor-commands.test.ts:125: expected s.window.command("code.format-document")',
    ).run();
    expect(s.applied).toEqual(["a:Format Document"]);
    // An editor in a dialog over the window keeps its commands to itself.
    const other = setup();
    try {
      const dialog = other.wire("b", { windowCommands: false });
      expect(other.window.command("code.format-document")).toBeNull();
      dialog.language.commandMenuItems()[1].click();
      expect(other.applied).toEqual(["b:Format Document"]);
    } finally {
      other.host.environment.dispose();
    }
  } finally {
    s.host.environment.dispose();
  }
});

test("with a symbol search, Go to Symbol in Project opens the palette on it", () => {
  const s = setup();
  try {
    const went: string[] = [];
    const search = symbolSearch({
      window: s.window,
      symbols: () => s.service.workspaceSymbols(),
      goTo: (definition) => void went.push(definition.kind),
    });
    expect(search.getPrefix()).toBe("");
    // No editor yet: the window's command still opens the search.
    expect(
      requireFixture(
        s.window.command("code.go-to-symbol"),
        'editor-commands.test.ts:153: expected s.window.command("code.go-to-symbol")',
      ).isEnabled(),
    ).toBe(true);
    requireFixture(
      s.window.command("code.go-to-symbol"),
      'editor-commands.test.ts:154: expected s.window.command("code.go-to-symbol")',
    ).run();
    const palette = requireFixture(
      windowSystem(s.window).commandPalette(),
      "editor-commands.test.ts:155: expected windowSystem(s.window).commandPalette()",
    );
    expect(palette.entries().map((e) => e.label)).toEqual(["A", "foo", "A", "foo"]);
    palette.pick(0);
    expect(went).toEqual(["source"]);
  } finally {
    s.host.environment.dispose();
  }
});

test("a window's code.* commands stop following the settings when it goes", () => {
  const s = setup();
  s.wire("a");
  const colors = requireFixture(
    s.window.command("code.semantic-colors"),
    'editor-commands.test.ts:167: expected s.window.command("code.semantic-colors")',
  );
  let reads = 0;
  const checked = colors.checked.bind(colors);
  colors.checked = (value) => {
    reads++;
    return checked(value);
  };
  const prefs = wrenEditorPrefs();
  const before = prefs.semanticColors.get();
  try {
    prefs.semanticColors.set(!before);
    expect(reads).toBe(1);
    s.window.dispose();
    prefs.semanticColors.set(before);
    expect(reads).toBe(1);
  } finally {
    prefs.semanticColors.set(before);
    s.host.environment.dispose();
  }
});

test("a code sample (read-only) has no Code commands", () => {
  const s = setup();
  try {
    const sample = s.wire("a", { readOnly: true });
    expect(s.window.commands().some((c) => c.id.startsWith("code."))).toBe(false);
    expect(sample.language.commandMenuItems()).toEqual([]);
  } finally {
    s.host.environment.dispose();
  }
});
