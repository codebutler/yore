import { expect, test } from "bun:test";
import { Button, Input, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { buildSignonView } from "./signon-view.ts";

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

for (const trigger of ["button", "enter"] as const) {
  test(`Buzz Sign On ${trigger} owns native completion returned after synchronous disposal`, async () => {
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: `buzz-signon-${trigger}` } });
    host.environment.mount(window);
    const pending = Promise.withResolvers<undefined>();
    const calls: string[] = [];
    const receivers: unknown[] = [];
    const admitted: Promise<unknown>[] = [];
    const own = host.environment.retirement.own.bind(host.environment.retirement);
    host.environment.retirement.own = (work) => {
      admitted.push(work);
      own(work);
    };
    const options = {
      initialName: "  Screen Name  ",
      onSignOn(this: unknown, name: string) {
        calls.push(name);
        receivers.push(this);
        window.dispose();
        return pending.promise;
      },
    };
    const view = buildSignonView(window, options);
    windowSystem(window).reveal(false);
    window.setVisibility(true).activate();
    window.flush();
    try {
      if (trigger === "button") {
        const button = required(
          descendants(window).find(
            (node) => node instanceof Button && node.getText() === "SIGN ON",
          ),
          "Buzz Sign On button",
        );
        host.renderer.emit({
          type: "press",
          id: button.id,
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          pointerType: "mouse",
          bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      } else {
        const field = required(
          descendants(window).find((node) => node instanceof Input),
          "Buzz screen name field",
        );
        host.renderer.emit({
          type: "key",
          id: field.id,
          kind: "down",
          key: "Enter",
          code: "Enter",
          repeat: false,
          composing: false,
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      }
      expect(calls).toEqual(["Screen Name"]);
      expect(receivers).toEqual([options]);
      expect(admitted).toContain(pending.promise);
      expect(window.lifecycle).toBe("disposed");
      let finished = false;
      const retirement = host.environment.retirement.settled().then(
        () => {
          finished = true;
        },
        (error: unknown) => {
          finished = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(finished).toBe(false);
      const failure = new Error(`Buzz Sign On ${trigger} failed`);
      pending.reject(failure);
      expect(await retirement).toBe(failure);
    } finally {
      view.dispose();
      window.dispose();
      host.environment.dispose();
    }
  });
}
