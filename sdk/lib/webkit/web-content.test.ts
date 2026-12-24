import { expect, test } from "bun:test";
import { Command } from "../../gui/commands.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import type { WebContentSessionFactory } from "../../gui/internal/engine-sessions.ts";
import { HELD_POLICY } from "../../gui/internal/web-page.ts";
import { recordingEnvironment, testSessionHost } from "../../gui/test-environment.ts";
import { Button, WebView, type KeyStrokeSample } from "../../gui/toolkit.ts";
import type {
  WebEngine,
  WebPage,
  WebPageOptions,
} from "../../platform/native/linux/webkit/engine.ts";
import {
  sandboxTokens,
  withDesktopWebChrome,
} from "../../platform/renderer/dom/web-view-document.ts";
import { windowTakes } from "./page-canvas.ts";
import { pagePolicy, sandboxPolicy, startWebContent } from "./web-content.ts";

test("a document may do only what its sandbox allows", () => {
  expect(sandboxPolicy(undefined)).toEqual({ policy: "", noScripts: false });
  expect(sandboxPolicy({})).toEqual({ policy: "sandbox", noScripts: true });
  expect(sandboxPolicy({ forms: true })).toEqual({
    policy: "sandbox allow-forms",
    noScripts: true,
  });
  expect(sandboxPolicy({ scripts: true })).toEqual({
    policy: "sandbox allow-scripts",
    noScripts: false,
  });
  // The app reaches into this one, so its own scripts are what is stopped.
  expect(sandboxPolicy({ sameOrigin: true })).toEqual({
    policy: "script-src 'none'; form-action 'none'",
    noScripts: true,
  });
});

test("the desktop's origin is never with scripts, as in the browser", () => {
  for (const forms of [false, true]) {
    const both = { scripts: true, sameOrigin: true, forms };
    expect(sandboxPolicy(both)).toEqual(sandboxPolicy({ scripts: true, forms }));
    expect(sandboxPolicy(both).policy).toBe(`sandbox ${sandboxTokens(both)}`);
  }
});

test("what holds a page back is in the policy the engine is given, beside its sandbox", () => {
  expect(pagePolicy({}, false)).toBe("sandbox");
  expect(pagePolicy(undefined, false)).toBe("");
  expect(pagePolicy(undefined, true)).toBe(HELD_POLICY);
  expect(pagePolicy({}, true)).toBe(`sandbox, ${HELD_POLICY}`);
  expect(pagePolicy({ sameOrigin: true }, true)).toBe(
    `script-src 'none'; form-action 'none', ${HELD_POLICY}`,
  );
  // A comma begins another policy, so there is none in one.
  expect(HELD_POLICY).not.toContain(",");
});

/** A renderer that shows no pages itself. */
class EngineRenderer extends RecordingRenderer {
  override command(...[tree, command]: Parameters<RecordingRenderer["command"]>) {
    if (command.type !== "measure-layout") return super.command(tree, command);
    const rect = { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 };
    return { type: "rect" as const, rect };
  }
}

test("a document that waits for the user is shown offline, and with a page of its own once it does not", async () => {
  const opened: { options: WebPageOptions; html: string[]; closed: boolean }[] = [];
  const nothing = () => {};
  const engine: WebEngine = {
    open(options) {
      const made = { options, html: [] as string[], closed: false };
      opened.push(made);
      const page: Partial<WebPage> = {
        listen: nothing,
        resize: nothing,
        show: nothing,
        focus: nothing,
        html: (html) => void made.html.push(html),
        close: () => void (made.closed = true),
      };
      return page as WebPage;
    },
    adopt: () => null,
    theme: nothing,
  };
  const webContent: WebContentSessionFactory = {
    label: "Test",
    start: (canvas, page, events, signal, stage) =>
      startWebContent(
        { engine: () => Promise.resolve(engine), opened: nothing, claim: () => nothing },
        canvas,
        page,
        events,
        { signal, owner: () => stage.owner(), chrome: (html) => withDesktopWebChrome(html, "") },
      ),
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const host = recordingEnvironment(320, true, {
    host: { sessions: testSessionHost({ webContent }) },
  });
  const view = new WebView().sandbox({});
  const bar = view.pictureBar();
  widgetKernel(view).mount(new EngineRenderer(), "letter", host.environment);
  const letter = '<!doctype html><head></head><img src="https://pictures.example/a.png">';
  view.document(letter, { desktopChrome: true });
  host.scheduler.flush();
  await settle();
  expect(opened.map(({ options }) => [options.offline, options.policy])).toEqual([
    [true, `sandbox, ${HELD_POLICY}`],
  ]);
  expect(opened[0]?.html).toHaveLength(1);

  const button = bar.childNodes.at(-1);
  if (!(button instanceof Button)) throw new Error("the bar has no button");
  recordingEnvironment().environment.mount(bar);
  button.activate();
  await settle();
  expect(opened.map(({ options, closed }) => [options.offline, options.policy, closed])).toEqual([
    [true, `sandbox, ${HELD_POLICY}`, true],
    [false, "sandbox", false],
  ]);
  expect(opened[1]?.html[0]).toContain("https://pictures.example/a.png");
  view.dispose();
});

test("a chord the window has a command on is the window's, a plain key the page's", () => {
  const window = { commands: () => [new Command("tab", "New Tab").shortcut("ctrl+t")] };
  const key = (over: Partial<KeyStrokeSample>) =>
    ({
      kind: "down",
      key: "t",
      code: "KeyT",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
      ...over,
    }) as KeyStrokeSample;
  expect(windowTakes(window, key({}))).toBe(true);
  expect(windowTakes(window, key({ key: "c", code: "KeyC" }))).toBe(false);
  expect(windowTakes(window, key({ ctrl: false }))).toBe(false);
  expect(windowTakes(null, key({}))).toBe(false);
  const others = {
    commands: () => [
      new Command("a", "A").shortcut("alt+arrowleft", "f5"),
      new Command("b", "B").shortcut("t"),
    ],
  };
  const plain = { ctrl: false };
  expect(windowTakes(others, key({ ...plain, alt: true, key: "ArrowLeft" }))).toBe(true);
  expect(windowTakes(others, key({ ...plain, key: "F5" }))).toBe(true);
  expect(windowTakes(others, key({ ...plain, key: "F6" }))).toBe(false);
  expect(windowTakes(others, key(plain))).toBe(false);
});
