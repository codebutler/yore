import { expect, test } from "bun:test";
import { Y, awarenessProtocol } from "../../../vendor/yjs/yjs.mjs";
import { createCodeEditorCollaboration } from "../../platform/code-editor-collaboration.ts";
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
      const code = new CodeEditor().doc(text.toString()).collaboration(registration.id).state
        .content.codeEditor!;
      const session = new TextEditingSession(text.toString());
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
    expect(alice.text.toString()).toBe("reset\r\n");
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
