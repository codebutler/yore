import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./code-editor.ts";
import { Box } from "./box.ts";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import type { EditingPresentation } from "../../../platform/renderer/editing-contract.ts";

const walk = (widget: RenderSnapshot): RenderSnapshot[] => [
  widget,
  ...widget.children.flatMap(walk),
];
const geometry = { left: 20, top: 30, right: 300, bottom: 220 };

test("find chrome uses independently owned toolkit fields and does not put IME into the document", async () => {
  const host = recordingEnvironment();
  const originalCommand = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, command) =>
    command.type === "measure"
      ? { type: "rect", rect: { ...geometry, width: 280, height: 190 } }
      : originalCommand(tree, command);
  const editor = new CodeEditor().doc("one two one");
  const mounted = host.environment.mount(editor);
  const inputs = host.renderer.mounts[0].inputs;
  const show = async (view: EditingPresentation) => {
    host.renderer.emit(
      {
        type: "code-editor-chrome",
        id: editor.id,
        chrome: {
          session: view.session,
          search: {
            open: view.search.open,
            focusRevision: view.search.focusRevision,
            query: view.search.query,
            matchCount: view.search.matches.length,
            error: view.search.error,
            pending: view.search.pending,
          },
          goToLine: view.goToLine,
          completion: view.completion,
          signatureHelp: view.signatureHelp,
          dataTip: view.dataTip,
          focused: true,
          space: geometry,
          caret: { left: 30, right: 31, top: 40, bottom: 60 },
          signature: null,
          tip: null,
        },
      },
      host.renderer.mounts[0],
    );
    await Promise.resolve();
    host.scheduler.flush();
  };
  try {
    await show(
      inputs.editing(editor.id, { input: { type: "command", action: { type: "open-search" } } }),
    );
    const popup = host.renderer.mounts[1];
    // Its fields are typed in.
    expect(popup.root.state.interactions.keysWithOpener).toBe(false);
    const nodes = walk(popup.root);
    const fields = nodes.filter((node) => node.kind === "text-field");
    expect(fields.map((node) => node.state.semantics.label)).toEqual(["Find", "Replace with"]);
    expect(
      nodes.filter((node) => node.kind === "checkbox").map((node) => node.state.content.text),
    ).toEqual(["Match case", "Whole word", "Regular expression"]);
    const field = fields[0];
    popup.inputs.editing(field.id, {
      input: { type: "preedit", text: "one", start: 3, length: 0 },
    });
    let document = inputs.editing(editor.id, { input: { type: "read" } });
    expect(document.document).toBe("one two one");
    expect(document.search.query.text).toBe("");
    popup.inputs.editing(field.id, { input: { type: "text", text: "one" } });
    document = inputs.editing(editor.id, { input: { type: "read" } });
    expect(document.search.query.text).toBe("one");
    expect(document.document).toBe("one two one");
    popup.inputs.editing(field.id, { input: { type: "command", action: { type: "undo" } } });
    expect(inputs.editing(editor.id, { input: { type: "read" } }).search.query.text).toBe("");
    await show(
      inputs.editing(editor.id, { input: { type: "search", input: { action: "close" } } }),
    );
    editor.doc("").completions({
      symbols: [
        { name: "Color", kind: "class", members: [], info: "A color value." },
        { name: "Column", kind: "class", members: [], info: "A column." },
      ],
    });
    editor.flush();
    const next = inputs.editing(editor.id, { input: { type: "text", text: "Col" } });
    expect(next.document).toBe("Col");
    expect(next.completion).not.toBeNull();
    await show(next);
    const completion = requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "find chrome uses independently owned toolkit fields and does not put IME into the document requires host.renderer.mounts.at(-1)",
    );
    const list = requiredFixtureValue(
      walk(completion.root).find((node) => node.state.semantics.role === "listbox"),
      'find chrome uses independently owned toolkit fields and does not put IME into the document requires walk(completion.root).find((node) => node.state.semantics.role === "listbox")',
    );
    expect(list).toBeDefined();
    // The editor is typed in while it is open.
    expect(completion.root.state.interactions.keysWithOpener).toBe(true);
    expect(widgetKernel(editor).state.semantics.controls).toBe(list.id);
    expect(widgetKernel(editor).state.semantics.activeDescendant).toBeDefined();
    await show(inputs.editing(editor.id, { input: { type: "completion", action: "close" } }));
    editor.doc("").completions({
      symbols: Array.from({ length: 500 }, (_, index) => ({
        name: `Col${String(index).padStart(3, "0")}`,
        kind: "class" as const,
        members: [],
      })),
    });
    editor.flush();
    await show(inputs.editing(editor.id, { input: { type: "text", text: "Col" } }));
    await show(
      inputs.editing(editor.id, { input: { type: "completion", action: "select", index: 450 } }),
    );
    const active = widgetKernel(editor).state.semantics.activeDescendant;
    const row = host.renderer.batches
      .flat()
      .flatMap((patch) => (patch.type === "children" ? patch.children.flatMap(walk) : []))
      .find((node) => node.id === active);
    expect(row?.state.semantics.role).toBe("option");
    expect(row && walk(row).some((node) => node.state.content.text === "Col450")).toBe(true);
    expect(
      host.renderer.commands.some((command) => command.type === "scroll-to" && command.top > 0),
    ).toBe(true);
    mounted.dispose();
    expect(host.environment.mountedRoots).toBe(0);
    editor.dispose();
  } finally {
    host.environment.dispose();
    await Promise.resolve();
  }
});

test("chrome drops delayed input from a moved editor and accepts its new session", async () => {
  const host = recordingEnvironment();
  const editor = new CodeEditor().doc("value").dataTips(true);
  const first = new Box().child(editor);
  const second = new Box();
  const mounted = host.environment.mount(new Box().children([first, second]));
  const inputs = host.renderer.mounts[0].inputs;
  const show = (view: EditingPresentation) => {
    host.renderer.emit(
      {
        type: "code-editor-chrome",
        id: editor.id,
        chrome: {
          session: view.session,
          search: {
            open: view.search.open,
            focusRevision: view.search.focusRevision,
            query: view.search.query,
            matchCount: view.search.matches.length,
            error: view.search.error,
            pending: view.search.pending,
          },
          goToLine: view.goToLine,
          completion: view.completion,
          signatureHelp: view.signatureHelp,
          dataTip: view.dataTip,
          focused: true,
          space: geometry,
          caret: geometry,
          signature: null,
          tip: null,
        },
      },
      host.renderer.mounts[0],
    );
  };
  try {
    const before = inputs.editing(editor.id, { input: { type: "read" } });
    show(before);
    await Promise.resolve();
    host.renderer.emit({ type: "code-editor-hover-position", id: editor.id, offset: 2 });
    second.append(editor);
    const after = inputs.editing(editor.id, { input: { type: "read" } });
    expect(after.session).not.toBe(before.session);
    host.scheduler.advance(200);
    expect(inputs.editing(editor.id, { input: { type: "read" } }).hover).toBeNull();

    // A retained renderer can still report its old projection after the move.
    show(before);
    host.renderer.emit({ type: "code-editor-hover-position", id: editor.id, offset: 2 });
    host.scheduler.advance(200);
    expect(inputs.editing(editor.id, { input: { type: "read" } }).hover).toBeNull();

    // Session IDs stringify identically, so this also checks the chrome's
    // identity comparison when all visible presentation data is unchanged.
    show(after);
    await Promise.resolve();
    host.renderer.emit({ type: "code-editor-hover-position", id: editor.id, offset: 2 });
    host.scheduler.advance(200);
    expect(inputs.editing(editor.id, { input: { type: "read" } }).hover?.expression).toBe("value");
  } finally {
    mounted.dispose();
    host.environment.dispose();
    await Promise.resolve();
  }
});
