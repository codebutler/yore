import { expect, test } from "bun:test";
import { Button, Image, Text, TextArea, Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { signal } from "../../sdk/std/signal.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { buildImView, type ImViewOpts } from "./im-window-view.ts";
import type { ImConvo } from "./store.ts";

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

for (const trigger of ["button", "enter", "typing"] as const) {
  test(`IM ${trigger} retains native work through reentrant disposal`, async () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "im-retirement" } });
    const pending = Promise.withResolvers<undefined>();
    const convo: ImConvo = {
      pubkey: "peer",
      screenName: signal("Peer"),
      messages: signal([]),
      typing: signal(null),
      lastStatus: "online",
      pendingRead: new Set(),
      loaded: true,
      typingHideTimer: null,
      lastTypingSentAt: 0,
    };
    const calls: string[] = [];
    const store: ImViewOpts["store"] = {
      imConvo: () => convo,
      sendIm(pubkey, text) {
        expect(this).toBe(store);
        expect(pubkey).toBe("peer");
        expect(editor.getValue()).toBe("");
        calls.push(text);
        win.dispose();
        return pending.promise;
      },
      sendTyping(pubkey) {
        expect(this).toBe(store);
        expect(pubkey).toBe("peer");
        calls.push("typing");
        win.dispose();
        return pending.promise;
      },
      identiconUri: () => Promise.resolve(""),
      isBuddy: () => false,
      addBuddy: () => Promise.resolve(),
      removeBuddy: () => Promise.resolve(),
      emitReadReceipts: () => Promise.resolve(),
    };
    host.environment.mount(win);
    const view = buildImView(win, {
      store,
      pubkey: "peer",
      cb: { onWarn() {}, onBlock() {}, onGetInfo() {}, onInspectSignature() {} },
    });
    win.visible(true);
    const editor = required(
      descendants(win).find((node): node is TextArea => node instanceof TextArea),
      "IM composer",
    );
    editor.value("  hello IM  ");
    try {
      if (trigger === "button") {
        const button = required(
          descendants(win).find(
            (node): node is Button =>
              node instanceof Button &&
              node.childNodes.some((child) => child instanceof Text && child.getText() === "Send"),
          ),
          "Send button",
        );
        host.renderer.emit({
          type: "press",
          id: button.id,
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        });
      } else {
        const key = trigger === "enter" ? "Enter" : "x";
        host.renderer.emit({
          type: "key",
          id: editor.id,
          kind: "down",
          key,
          code: trigger === "enter" ? "Enter" : "KeyX",
          repeat: false,
          composing: false,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        });
      }
      expect(calls).toEqual([trigger === "typing" ? "typing" : "hello IM"]);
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
      const failure = new Error("IM operation failed");
      pending.reject(failure);
      try {
        await retirement;
        throw new Error("IM failure must remain owned");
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

test("IM thread and toolbar render smileys via Yoremoji font without SVG images", () => {
  const host = recordingEnvironment();
  const win = new Window({ frame: { name: "im-smileys" } });
  const convo: ImConvo = {
    pubkey: "peer",
    screenName: signal("Peer"),
    messages: signal([
      {
        id: "m1",
        ts: 1_700_000_000_000,
        direction: "in",
        screenName: "Peer",
        body: { text: "hey :D ;)" },
      },
    ]),
    typing: signal(null),
    lastStatus: "online",
    pendingRead: new Set(),
    loaded: true,
    typingHideTimer: null,
    lastTypingSentAt: 0,
  };
  const store: ImViewOpts["store"] = {
    imConvo: () => convo,
    sendIm: () => Promise.resolve(),
    sendTyping: () => Promise.resolve(),
    identiconUri: () => Promise.resolve(""),
    isBuddy: () => false,
    addBuddy: () => Promise.resolve(),
    removeBuddy: () => Promise.resolve(),
    emitReadReceipts: () => Promise.resolve(),
  };
  host.environment.mount(win);
  const view = buildImView(win, {
    store,
    pubkey: "peer",
    cb: { onWarn() {}, onBlock() {}, onGetInfo() {}, onInspectSignature() {} },
  });
  try {
    const nodes = descendants(win);
    const texts = nodes.filter((n): n is Text => n instanceof Text).map((n) => n.getText());
    expect(texts).toContain("😊");
    expect(texts).toContain("😄");
    expect(texts).toContain("😉");
    const yoremojiImages = nodes.filter(
      (n): n is Image => n instanceof Image && (n.getSource() ?? "").includes("yoremoji/"),
    );
    expect(yoremojiImages).toHaveLength(0);
  } finally {
    view.dispose();
    win.dispose();
  }
});
