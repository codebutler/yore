// Retained Buzz Console view: one VM at a time, with a resizable VM list,
// inspector, and interactive transcript.

import { mountedEnvironmentOf } from "../../../sdk/gui/environment.ts";
import {
  Box,
  Button,
  Console,
  Notice,
  SplitView,
  StatusBar,
  Text,
  Tree,
  windowColor,
  type TreeNode,
} from "../../../sdk/gui/toolkit.ts";
import type { ConsoleEntryKind, Window } from "../../../sdk/gui/toolkit.ts";
import type { WrenDebugVariable } from "../../../sdk/wren/index.ts";
import { mountView, type MountedView } from "../../../sdk/gui/view.ts";

/** One row of the VM list: a script, whether it has a live VM, its errors. */
export interface ScriptEntry {
  name: string;
  live: boolean;
  errors: number;
}

export type ConsoleViewHandle = MountedView<ConsoleViewControls>;

interface ConsoleViewControls {
  root: Window;
  prompt: Console;
  append(text: string, kind: ConsoleEntryKind): void;
  clear(): void;
  setStats(text: string): void;
  continuation(value: boolean): void;
  focusPrompt(): void;
  setScripts(scripts: ScriptEntry[], selected: string | null): void;
  setInspector(globals: WrenDebugVariable[] | string): void;
  /** The scripts that do not respond, each on a bar with an End button. */
  setNotResponding(names: readonly string[]): void;
}

export function buildConsoleView(
  window: Window,
  onSubmit: (line: string) => unknown = () => {},
  onSelect: (name: string) => unknown = () => {},
  onEnd: (name: string) => void = () => {},
): ConsoleViewHandle {
  return mountView(window, () => {
    const vms = new Tree()
      .ariaLabel("Virtual machines")
      .grow()
      .minH(0)
      .onSelect((id) => {
        // Tree selection ignores callback results. Capture the real owner
        // before the bare callback can dispose or remount this view.
        const owner = mountedEnvironmentOf(window);
        const completion = onSelect(id);
        if (completion instanceof Promise) {
          if (owner) owner.retirement.own(completion);
          else
            void completion.catch(async (error: unknown) => {
              const logger: { error(...args: unknown[]): unknown } = console;
              try {
                await logger.error("[buzz-console] selection failed:", error);
              } catch {
                /* diagnostic only */
              }
            });
        }
      });
    const vmPane = new Box()
      .flexCol()
      .minW(0)
      .minH(0)
      .children([new Text("VMs").style("section").p(8), vms]);
    const inspector = new Tree().ariaLabel("VM inspector").grow().minH(0);
    const note = new Text("No VM selected.").p(8);
    const inspectorPane = new Box()
      .flexCol()
      .minW(0)
      .minH(0)
      .children([new Text("VM inspector").style("section").p(8), note, inspector]);
    const transcript = new Console({
      prompt: { placeholder: "Run Wren in this VM…", language: "wren" },
      maxScrollback: 1000,
    })
      .grow()
      .minH(0)
      .onSubmit(({ line }) => onSubmit(line));
    // SplitView sizes only its fixed pane; the other must grow to fill.
    const consolePane = new Box()
      .flexCol()
      .grow()
      .minW(0)
      .minH(0)
      .children([new Text("Console").style("section").p(8), transcript]);
    const stats = new Text().style("inline");
    const right = new SplitView(inspectorPane, consolePane, {
      axis: "x",
      persistKey: "buzz.console.inspector.w",
      defaultPx: 220,
      min: 140,
      max: 500,
    });
    const body = new SplitView(vmPane, right, {
      axis: "x",
      persistKey: "buzz.console.vms.w",
      defaultPx: 170,
      min: 120,
      max: 360,
    });
    const hung = new Box().flexCol().flexNone();
    window
      .fill()
      .background(windowColor())
      .child(hung)
      .child(body)
      .child(new StatusBar().child(stats));

    return {
      root: window,
      prompt: transcript,
      append(text, kind) {
        transcript.appendEntries({ text, kind });
      },
      clear() {
        transcript.clear();
      },
      setStats(text) {
        stats.text(text);
      },
      continuation(value) {
        transcript.continuation(value);
      },
      focusPrompt() {
        transcript.focusPrompt();
      },
      setScripts(scripts, selected) {
        vms
          .nodes(
            scripts.map(({ name, live, errors }) => ({
              id: name,
              label: name,
              // A script with no VM (failed or disabled) still lists, dimmed,
              // so its transcript and errors can be read.
              icon: errors > 0 ? "warning-diamond" : "terminal",
              muted: !live,
              ...(errors > 0 ? { count: errors } : {}),
            })),
          )
          .value(selected);
      },
      setNotResponding(names) {
        const gone = [...hung.childNodes];
        hung.replaceChildren(
          names.map((name) =>
            new Notice("error")
              .flexRow()
              .gap(8)
              .padX(8)
              .padY(4)
              .child(new Text(`${name} is not responding.`).style("inline").grow().minW(0))
              .child(
                new Button("End").ariaLabel(`End ${name}`).onClick(() => {
                  onEnd(name);
                }),
              ),
          ),
        );
        for (const bar of gone) bar.dispose();
      },
      setInspector(value) {
        if (typeof value === "string") {
          note.text(value).visible(value !== "");
          inspector.nodes([]);
          return;
        }
        // An empty note still takes its padding and a line, so hide it.
        note.text("No globals yet.").visible(value.length === 0);
        const nodes: TreeNode[] = value.map((item, index) => ({
          id: String(index),
          label: `${item.name}: ${item.type}`,
          children: [{ id: `${String(index)}/value`, label: item.value }],
        }));
        inspector.nodes(nodes);
      },
    };
  });
}
