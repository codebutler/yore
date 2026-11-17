import { expect, spyOn, test } from "bun:test";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { articleDocument, xrefHref } from "./article-document.ts";
import { createOmniaContent, type OmniaContentHooks } from "./content.ts";

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

for (const mode of ["home", "article"] as const) {
  test(`${mode} navigation retains its exact native completion across reentrant disposal`, async () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: `omnia-${mode}` } });
    let reject = (_reason: unknown): void => {
      throw new Error("Promise executor did not initialize");
    };
    const pending = new Promise<undefined>((_resolve, rejectPending) => {
      reject = rejectPending;
    });
    const calls: string[] = [];
    const hooks: OmniaContentHooks = {
      onSection(key) {
        expect(this).toBe(hooks);
        calls.push(key);
        win.dispose();
        return pending;
      },
      onXref(title) {
        expect(this).toBe(hooks);
        calls.push(title);
        win.dispose();
        return pending;
      },
      onRandom() {},
      onInstallFigures() {},
    };
    const content = createOmniaContent(hooks);
    win.child(content.pane);
    host.environment.mount(win);
    win.setVisibility(true);
    if (mode === "home")
      content.loadHome([
        { title: "Contents", detail: "Test section", action: { type: "section", key: "science" } },
      ]);
    else content.loadEntry(articleDocument("Example", '<p><a data-xref="Target">Target</a></p>'));
    const own = spyOn(host.environment.retirement, "own");
    try {
      if (mode === "home") {
        const link = required(
          descendants(win).find(
            (node) => node instanceof Box && node.getAriaLabel() === "Contents: Test section",
          ),
          "Home Contents link",
        );
        host.renderer.emit({
          type: "press",
          id: link.id,
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
          modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        });
      } else {
        expect(
          host.renderer.emit({ type: "link", id: content.article.id, href: xrefHref("Target") }),
        ).toEqual({ type: "consume" });
      }
      expect(calls).toEqual([mode === "home" ? "science" : "Target"]);
      expect(own.mock.calls.at(0)?.[0]).toBe(pending);
      const failure = new Error("Navigation failed");
      const settled = host.environment.retirement.settled().then(
        () => null,
        (error: unknown) => error,
      );
      reject(failure);
      expect(await settled).toBe(failure);
    } finally {
      own.mockRestore();
      win.dispose();
      host.environment.dispose();
    }
  });
}
