import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Y, awarenessProtocol } from "../../../vendor/yjs/yjs.mjs";
import { createCodeEditorCollaboration } from "../../platform/code-editor-collaboration.ts";
import { TextCollaboration } from "./text-collaboration.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";
import { createReplacementRequestId } from "./editing-session-contract.ts";

test("shared editors converge, map remote presence and undo only their local author", async () => {
  const a = new Y.Doc(),
    b = new Y.Doc();
  a.getText("text").insert(0, "hello");
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "network");
  const peers = await Promise.all(
    [a, b].map(async (doc, index) => {
      const text = doc.getText("text");
      const awareness = new awarenessProtocol.Awareness(doc);
      awareness.setLocalStateField("user", { name: index ? "Bob" : "Alice", color: "#336699" });
      const undoManager = new Y.UndoManager(text);
      const registration = await createCodeEditorCollaboration({ text, awareness, undoManager });
      const code = requiredFixtureValue(
        widgetKernel(new CodeEditor().doc(text.toJSON()).collaboration(registration.id)).state
          .content.codeEditor,
        "shared editors converge, map remote presence and undo only their local author requires widgetKernel(new CodeEditor().doc(text.toJSON()).collaboration(registration.id)).state .content.co",
      );
      const session = new TextEditingSession(text.toJSON());
      const apply = (input: EditingInput) => session.apply({ input }, false, { codeState: code });
      apply({ type: "read" });
      apply({ type: "focus", focused: true });
      return { text, awareness, undoManager, registration, session, apply };
    }),
  );
  try {
    const [alice, bob] = peers;
    alice.apply({ type: "select", anchor: 0, focus: 0 });
    alice.apply({ type: "text", text: "A" });
    bob.apply({ type: "select", anchor: 5, focus: 5 });
    bob.apply({ type: "text", text: "B" });
    const updateA = Y.encodeStateAsUpdate(a),
      updateB = Y.encodeStateAsUpdate(b);
    Y.applyUpdate(a, updateB, "network");
    Y.applyUpdate(b, updateA, "network");
    expect(alice.apply({ type: "read" }).document).toBe("AhelloB");
    expect(bob.apply({ type: "read" }).document).toBe("AhelloB");
    alice.apply({ type: "select", anchor: 1, focus: 4 });
    awarenessProtocol.applyAwarenessUpdate(
      bob.awareness,
      awarenessProtocol.encodeAwarenessUpdate(alice.awareness, [alice.awareness.clientID]),
      "network",
    );
    expect(bob.apply({ type: "read" }).remoteSelections).toMatchObject([
      { name: "Alice", anchor: 1, focus: 4 },
    ]);
    alice.apply({
      type: "select-ranges",
      ranges: [
        { anchor: 1, focus: 4 },
        { anchor: 6, focus: 6 },
      ],
      primary: 0,
    });
    awarenessProtocol.applyAwarenessUpdate(
      bob.awareness,
      awarenessProtocol.encodeAwarenessUpdate(alice.awareness, [alice.awareness.clientID]),
      "network",
    );
    expect(bob.apply({ type: "read" }).remoteSelections).toMatchObject([
      { name: "Alice", anchor: 1, focus: 4 },
      { name: "Alice", anchor: 6, focus: 6 },
    ]);
    alice.apply({ type: "command", action: { type: "undo" } });
    expect(alice.apply({ type: "read" }).document).toBe("helloB");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "network");
    expect(bob.apply({ type: "read" }).document).toBe("helloB");
    alice.apply({ type: "command", action: { type: "redo" } });
    expect(alice.apply({ type: "read" }).document).toBe("AhelloB");
    const previous = alice.apply({ type: "read" });
    alice.apply({
      type: "replacement",
      request: {
        type: "editing-replacement-request",
        session: previous.session,
        request: createReplacementRequestId(),
        baseRevision: previous.state.revision,
        text: "reset\r\n",
        selection: { anchor: 0, focus: 0 },
        composition: "cancel",
        undo: "reset",
      },
    });
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "network");
    expect(alice.text.toJSON()).toBe("reset\r\n");
    expect(bob.apply({ type: "read" }).document).toBe("reset\r\n");
    expect(alice.apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
      type: "boolean",
      value: false,
    });
    alice.registration.dispose();
    alice.registration.dispose();
    expect(alice.awareness.getLocalState()?.cursor).toBeNull();
  } finally {
    for (const peer of peers) {
      peer.session.dispose();
      peer.registration.dispose();
      peer.undoManager.destroy();
      peer.awareness.destroy();
    }
    a.destroy();
    b.destroy();
  }
});

test("malformed remote presence is ignored while valid relative positions and peer metadata survive", async () => {
  const doc = new Y.Doc();
  const text = doc.getText("text");
  text.insert(0, "hello");
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState({});
  const undoManager = new Y.UndoManager(text);
  const registration = await createCodeEditorCollaboration({ text, awareness, undoManager });
  const binding = new TextCollaboration(
    registration.id,
    () => {},
    () => {},
  );
  const anchor: unknown = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 1));
  const head: unknown = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 4));
  const client = awareness.clientID + 1;
  try {
    awareness.getStates().set(client, {
      cursor: { anchor, head },
      yoreSelections: {
        version: 1,
        ranges: [null, { anchor: { item: { client: "bad", clock: 0 } }, head }, { anchor, head }],
      },
      user: { name: "Peer", color: "#336699" },
    });
    expect(binding.selections()).toEqual([
      { client, anchor: 1, focus: 4, name: "Peer", color: { rgb: [51, 102, 153], opacity: 1 } },
    ]);
    awareness
      .getStates()
      .set(client, { cursor: { anchor, head }, user: { name: 42, color: false } });
    expect(binding.selections()).toEqual([
      { client, anchor: 1, focus: 4, name: "Collaborator", color: { token: "share", opacity: 1 } },
    ]);
    awareness.getStates().set(client, { cursor: { anchor: { assoc: "bad" }, head } });
    expect(binding.selections()).toEqual([]);
  } finally {
    binding.dispose();
    registration.dispose();
    awareness.destroy();
    undoManager.destroy();
    doc.destroy();
  }
});
