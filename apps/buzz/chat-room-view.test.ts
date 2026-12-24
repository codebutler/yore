import { afterEach, beforeEach, expect, test } from "bun:test";
import { Button, Image, Text, TextArea, Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { signal } from "../../sdk/std/signal.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { buildRoomView, type RoomViewOpts } from "./chat-room-view.ts";
import type { RoomConvo } from "./store.ts";

// A message's time is written with the hours the user chose.
let releaseStorage = () => {};
beforeEach(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterEach(() => {
  releaseStorage();
});

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

for (const trigger of ["button", "enter"] as const) {
  test(`room ${trigger} send retains its owner through reentrant disposal`, async () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "room-send" } });
    const pending = Promise.withResolvers<undefined>();
    const convo: RoomConvo = {
      slug: "example",
      messages: signal([]),
      members: signal([]),
      topic: signal(""),
      room: null,
    };
    const calls: string[] = [];
    const store: RoomViewOpts["store"] = {
      roomConvo(slug) {
        expect(this).toBe(store);
        expect(slug).toBe("example");
        return convo;
      },
      roomSend(slug, text) {
        expect(this).toBe(store);
        expect(editor.getValue()).toBe("");
        calls.push(slug, text);
        win.dispose();
        return pending.promise;
      },
      identiconUri: () => Promise.resolve(""),
    };
    host.environment.mount(win);
    const view = buildRoomView(win, {
      store,
      slug: "example",
      cb: { onOpenIm() {}, onOpenGetInfo() {}, onSendInvite() {}, onInspectSignature() {} },
    });
    win.visible(true);
    const editor = required(
      descendants(win).find((node): node is TextArea => node instanceof TextArea),
      "room composer",
    );
    editor.value("  hello room  ");
    try {
      if (trigger === "button") {
        const send = required(
          descendants(win).find(
            (node): node is Button => node instanceof Button && node.getText() === "Send",
          ),
          "Send button",
        );
        host.renderer.emit({
          type: "press",
          id: send.id,
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      } else {
        host.renderer.emit({
          type: "key",
          id: editor.id,
          kind: "down",
          key: "Enter",
          code: "Enter",
          repeat: false,
          composing: false,
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      }
      expect(calls).toEqual(["example", "hello room"]);
      let settled = false;
      const retirement = host.environment.retirement.settled();
      const observed = retirement.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      const failure = new Error("room send failed");
      pending.reject(failure);
      try {
        await retirement;
        throw new Error("room send failure must remain owned");
      } catch (error) {
        expect(error).toBe(failure);
      }
      await observed;
    } finally {
      pending.resolve();
      view.dispose();
      win.dispose();
    }
  });
}

test("room messages and toolbar render smileys via Yoremoji font without SVG images", () => {
  const host = recordingEnvironment();
  const win = new Window({ frame: { name: "room-smileys" } });
  const convo: RoomConvo = {
    slug: "example",
    messages: signal([
      {
        id: "m1",
        ts: 1_700_000_000_000,
        fromSelf: false,
        fromPubkey: "",
        screenName: "Alice",
        body: { text: "hello :) <3" },
      },
    ]),
    members: signal([]),
    topic: signal(""),
    room: null,
  };
  const store: RoomViewOpts["store"] = {
    roomConvo: () => convo,
    roomSend: () => Promise.resolve(),
    identiconUri: () => Promise.resolve(""),
  };
  host.environment.mount(win);
  const view = buildRoomView(win, {
    store,
    slug: "example",
    cb: { onOpenIm() {}, onOpenGetInfo() {}, onSendInvite() {}, onInspectSignature() {} },
  });
  try {
    const nodes = descendants(win);
    const texts = nodes.filter((n): n is Text => n instanceof Text).map((n) => n.getText());
    expect(texts).toContain("😊");
    expect(texts).toContain("🙂");
    expect(texts).toContain("🧡");
    const yoremojiImages = nodes.filter(
      (n): n is Image => n instanceof Image && (n.getSource() ?? "").includes("yoremoji/"),
    );
    expect(yoremojiImages).toHaveLength(0);
  } finally {
    view.dispose();
    win.dispose();
  }
});
