// Groove's song editor. The model owns notes/history; this view only binds
// toolkit controls and the piano-roll interaction/scene to that model.
import {
  Box,
  Button,
  Command,
  Input,
  Menu,
  Select,
  StatusBar,
  Style,
  Text,
  ToolbarItem,
  Toolbar,
  VectorCanvas,
  each,
  type EditOperation,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { computed, effect, signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { Color } from "../../sdk/std/color.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { promptDialog } from "../../sdk/system/dialog.ts";
import { type Editor, noteName } from "./model.ts";
import type { Transport } from "./transport.ts";
import { createRoll } from "./piano-roll.ts";
import { INSTRUMENTS } from "./instruments.ts";
import { grooveContextMenu } from "./context-menu.ts";
import { itemAt } from "../../sdk/std/array.ts";

export interface GrooveViewOptions {
  editor: Editor;
  transport: Transport;
  saveStatus: ReadSignal<string>;
  library(): void;
  report(error: unknown): void;
}
function grooveView(cx: ViewCx, options: GrooveViewOptions) {
  const { editor: e, transport: t } = options;
  const roll = createRoll(e, t);
  const hasSelection = computed(() => e.selected.get().length > 0);
  const short = (n: number) => Number(n.toFixed(3)).toString();
  function numberField(
    label: string,
    value: ReadSignal<string>,
    apply: (value: number) => void,
    min: number,
    max: number,
    step = 1,
    width = 66,
  ) {
    const input = new Input()
      .numeric({ min, max, step })
      .ariaLabel(label)
      .w(width)
      .bindValue(value);
    input.onBlurValue((v) => {
      const number = Number(v);
      if (v.trim() && Number.isFinite(number) && number >= min && number <= max) {
        if (number !== Number(value.get())) apply(number);
      } else input.value(value.get());
    });
    input.onKeyStroke((key) => {
      if (key.kind === "down" && key.key === "Enter") {
        const number = Number(input.getValue());
        if (
          Number.isFinite(number) &&
          number >= min &&
          number <= max &&
          number !== Number(value.get())
        )
          apply(number);
        return { type: "consume" };
      }
      return undefined;
    });
    return new Box().flexRow().items("center").gap(4).child(new Text(label).size(13)).child(input);
  }
  const instrument = new Select(
    INSTRUMENTS.map((name, index) => ({
      value: String(index),
      label: `${String(index + 1)}. ${name}`,
    })),
  )
    .ariaLabel("Instrument")
    .bindEnabled(computed(() => e.active.get()?.channel !== 9))
    .w(210)
    .bindValue(computed(() => String(e.active.get()?.program ?? 0)))
    .onChange((value) => {
      e.instrument(Number(value));
    });
  // ── Commands ──────────────────────────────────────────────────────────────
  const libraryCommand = new Command("groove.library", "Library…")
    .group("File")
    .tooltip("Open a MIDI from your music library")
    .onRun(() => {
      options.library();
    });
  const playCommand = new Command("groove.play", "Play / Pause")
    .icon("play")
    .group("Transport")
    .tooltip("Play / pause")
    .shortcut("space")
    .bindChecked(t.playing)
    .onRun(() => void t.toggle());
  const stopCommand = new Command("groove.stop", "Stop and Rewind")
    .icon("stop")
    .group("Transport")
    .tooltip("Stop and rewind")
    .onRun(() => {
      t.stop();
      e.cursor.set(0);
      e.page.set(0);
    });
  const selectToolCommand = new Command("groove.tool-select", "Select")
    .group("Tool")
    .indicator("radio")
    .bindChecked(computed(() => roll.tool.get() === "select"))
    .onRun(() => {
      roll.tool.set("select");
    });
  const drawToolCommand = new Command("groove.tool-draw", "Draw")
    .group("Tool")
    .indicator("radio")
    .bindChecked(computed(() => roll.tool.get() === "draw"))
    .onRun(() => {
      roll.tool.set("draw");
    });
  const octaveDownCommand = new Command("groove.octave-down", "Oct −")
    .group("View")
    .tooltip("Lower octave")
    .onRun(() => {
      e.topPitch.set(Math.max(35, e.topPitch.get() - 12));
    });
  const octaveUpCommand = new Command("groove.octave-up", "Oct +")
    .group("View")
    .tooltip("Higher octave")
    .onRun(() => {
      e.topPitch.set(Math.min(127, e.topPitch.get() + 12));
    });
  const deleteCommand = new Command("groove.delete", "Delete Notes")
    .icon("trash")
    .group("Edit")
    .shortcut("delete", "backspace")
    .bindEnabled(hasSelection)
    .onRun(() => {
      e.remove();
    });
  for (const command of [
    libraryCommand,
    playCommand,
    stopCommand,
    selectToolCommand,
    drawToolCommand,
    octaveDownCommand,
    octaveUpCommand,
    deleteCommand,
  ])
    cx.window.addCommand(command);
  cx.window.titleCommands(["groove.library"]);

  // The slot: the former top toolbar, in its order. The tempo field and the
  // BEAT readout are widgets, so they are toolbar items.
  cx.window.addToolbarItem(
    new ToolbarItem("groove.tempo", "Tempo").content(
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .child(
          numberField(
            "Tempo",
            computed(() => short(e.bpm.get())),
            e.tempo,
            4,
            1000,
            1,
          ),
        )
        .child(new Text().size(12).opacity(0.6).text("at cursor")),
    ),
  );
  cx.window.addToolbarItem(
    new ToolbarItem("groove.beat", "Beat").content(
      new Text()
        .size(14)
        .bindText(computed(() => `BEAT ${short(e.cursor.get() / e.song.get().ppq + 1)}`)),
    ),
  );
  cx.window.toolbar(
    [
      "groove.library",
      "groove.play",
      "groove.stop",
      "groove.tempo",
      "flexible-space",
      "groove.beat",
    ],
    { id: "main" },
  );

  const tracks = each(
    e.parts,
    (part) =>
      new Button()
        .look("ghost")
        .align("left")
        .p(7)
        .wFull()
        .child(
          new Box()
            .flexCol()
            .gap(3)
            .child(new Text(part.name).size(15))
            .child(
              new Text(
                `CH ${String(part.channel + 1)} · ${String(part.channel === 9 ? "Drums" : INSTRUMENTS[part.program])}`,
              )
                .size(12)
                .opacity(0.65),
            )
            .child(new Text(`${String(part.notes.length)} notes`).size(12).opacity(0.5)),
        )
        .bindSelected(computed(() => e.active.get() === part))
        .selectedStyle(
          new Style()
            .background(Color.accent.withOpacity(0.14))
            .border(Color.accent.withOpacity(0.4)),
        )
        .onClick(() => {
          e.pickLane(e.key(part));
        }),
    new Box().flexCol().gap(2).scrollY().grow(),
  );
  const trackMenu = new Menu().replaceItems([
    new Menu("Add instrument track").onClick(() => {
      try {
        e.addTrack();
      } catch (error) {
        options.report(error);
      }
    }),
    new Menu("Add drum track").onClick(() => {
      e.addTrack(true);
    }),
    new Menu("Rename track…").onClick(async () => {
      const name = await promptDialog("Track name", {
        title: "Rename Track",
        defaultValue: e.active.get()?.name ?? "",
        parent: cx.window,
      });
      if (name) e.rename(name);
    }),
  ]);
  const sidebar = new Box()
    .flexCol()
    .w(190)
    .minW(140)
    .borderRight(Color.accent.withOpacity(0.25))
    .child(
      new Box()
        .flexRow()
        .items("center")
        .p(6)
        .gap(4)
        .child(new Text("TRACKS").size(13).grow())
        .child(new Button().look("tool").icon("plus").ariaLabel("Track actions").menu(trackMenu)),
    )
    .child(tracks);
  const controls = new Toolbar()
    .gap(5)
    .child(selectToolCommand.toolButton())
    .child(drawToolCommand.toolButton())
    .child(instrument)
    .child(new Text("Snap").size(13))
    .child(
      new Select([
        { value: "0", label: "Off" },
        { value: "1", label: "1/4" },
        { value: "0.5", label: "1/8" },
        { value: "0.25", label: "1/16" },
        { value: "0.125", label: "1/32" },
        { value: String(1 / 3), label: "Triplet" },
      ])
        .ariaLabel("Snap")
        .w(78)
        .bindValue(computed(() => String(e.snap.get())))
        .onChange((v) => {
          e.snap.set(Number(v));
        }),
    )
    .child(new Box().grow())
    // The captions are short; the buttons are named as before.
    .child(octaveDownCommand.toolButton().ariaLabel("Lower octave"))
    .child(octaveUpCommand.toolButton().ariaLabel("Higher octave"));
  const canvas = new VectorCanvas()
    .ariaLabel("Piano roll")
    .grow()
    .minH(260)
    .onVectorPointer(roll.pointer);
  effect(() => canvas.scene(roll.scene()));
  // Undo, Redo, the clipboard and Select All act on the piano roll while it
  // has the focus. Undo and Redo are the document history the window answers
  // for elsewhere, so each press goes to exactly one of them. The clipboard
  // and Select All also act on the notes from anywhere else in the body (a
  // track row's button just pressed): the body declares them too, and the
  // roll, nearer the focus, wins while it has it.
  const historyTick = signal(0);
  onCleanup(
    e.history.subscribe(() => {
      historyTick.set(historyTick.get() + 1);
    }),
  );
  const noteOperations = computed(() => {
    const operations: EditOperation[] = ["select-all", "paste"];
    if (hasSelection.get()) operations.push("cut", "copy");
    return operations;
  });
  const runEdit = (operation: EditOperation) => {
    switch (operation) {
      case "undo":
        e.history.undo();
        break;
      case "redo":
        e.history.redo();
        break;
      case "select-all":
        e.selection.set(e.active.get()?.notes.map((n) => n.id) ?? []);
        break;
      case "copy":
        e.copy();
        break;
      case "cut":
        e.copy();
        e.remove();
        break;
      case "paste":
        e.paste();
        break;
    }
  };
  canvas
    .takeFocusOnPress()
    .bindEditOperations(
      computed(() => {
        historyTick.get();
        const operations = [...noteOperations.get()];
        if (e.history.canUndo()) operations.push("undo");
        if (e.history.canRedo()) operations.push("redo");
        return operations;
      }),
    )
    .onEditCommand(runEdit);
  canvas.onRightClick((event) => {
    // takeFocusOnPress covers the primary button only: a right-click focuses
    // the roll itself, so the Edit rows act on the notes, not on a field the
    // user was last typing in.
    canvas.focus();
    openContextMenu(event.x, event.y, grooveContextMenu(cx.window), environmentOf(canvas));
  });
  const navigation = new Toolbar()
    .gap(5)
    .child(
      new Button("Previous")
        .look("tool")
        .ariaLabel("Previous beats")
        .onClick(() => {
          e.page.set(Math.max(0, e.page.get() - e.span.get()));
        }),
    )
    .child(
      numberField(
        "First beat",
        computed(() => short(e.page.get() + 1)),
        (n) => {
          e.page.set(n - 1);
        },
        1,
        1e7,
        1,
        84,
      ),
    )
    .child(
      new Button("Next")
        .look("tool")
        .ariaLabel("Next beats")
        .onClick(() => {
          e.page.set(e.page.get() + e.span.get());
        }),
    )
    .child(new Text("Zoom").size(13))
    .child(
      new Select([4, 8, 16, 32, 64].map((n) => ({ value: String(n), label: `${String(n)} beats` })))
        .w(95)
        .ariaLabel("Visible beats")
        .bindValue(computed(() => String(e.span.get())))
        .onChange((v) => {
          e.span.set(Number(v));
        }),
    )
    .child(new Box().grow())
    .child(
      new Text()
        .size(12)
        .opacity(0.65)
        .bindText(
          computed(
            () =>
              `${String(Math.ceil(e.end.get() / e.song.get().ppq))} beats · ${String(e.song.get().ppq)} PPQ`,
          ),
        ),
    );
  const properties = new Toolbar()
    .gap(8)
    .bindEnabled(hasSelection)
    .child(
      new Text()
        .w(65)
        .size(13)
        .bindText(
          computed(() =>
            (() => {
              const selected = e.selected.get();
              if (selected.length > 1) return `${String(selected.length)} notes`;
              const note = selected[0];
              return note ? noteName(note.pitch) : "No note";
            })(),
          ),
        ),
    )
    .child(
      numberField(
        "Pitch",
        computed(() => String(e.selected.get()[0]?.pitch ?? 60)),
        (pitch) => {
          e.update(e.selected.get().map((n) => ({ id: n.id, pitch })));
        },
        0,
        127,
      ),
    )
    .child(
      numberField(
        "Start beat",
        computed(() => short((e.selected.get()[0]?.tick ?? 0) / e.song.get().ppq + 1)),
        (beat) => {
          const first = itemAt(e.selected.get(), 0);
          if (first)
            e.update(
              e.selected.get().map((n) => ({
                id: n.id,
                tick: n.tick + (beat - 1) * e.song.get().ppq - first.tick,
              })),
            );
        },
        1,
        1e7,
        0.25,
        82,
      ),
    )
    .child(
      numberField(
        "Length",
        computed(() => short((e.selected.get()[0]?.duration ?? 120) / e.song.get().ppq)),
        (beats) => {
          e.update(e.selected.get().map((n) => ({ id: n.id, duration: beats * e.song.get().ppq })));
        },
        1 / e.song.get().ppq,
        1e7,
        0.25,
        78,
      ),
    )
    .child(
      numberField(
        "Velocity",
        computed(() => String(e.selected.get()[0]?.velocity ?? 100)),
        (velocity) => {
          e.update(e.selected.get().map((n) => ({ id: n.id, velocity })));
        },
        1,
        127,
      ),
    );
  const body = new Box()
    .flexRow()
    .items("stretch")
    .grow()
    .minH(0)
    .bindEditOperations(noteOperations)
    .onEditCommand(runEdit)
    .child(sidebar)
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .child(controls)
        .child(canvas)
        .child(navigation)
        .child(properties),
    );
  const status = new StatusBar()
    .gap(8)
    .child(
      new Text()
        .size(12)
        .grow()
        .bindText(
          computed(
            () =>
              t.message.get() ||
              (t.playing.get()
                ? "Playing · edit a note to stop playback"
                : "Draw to add · drag to move · drag right edge to resize · Shift-click to select"),
          ),
        ),
    )
    .child(new Text().size(12).bindText(options.saveStatus));
  // Transposing and moving the selection stay keys: nothing else claims the
  // arrows. Everything else the keyboard did is a command or an edit operation.
  cx.window.onKey((key) => {
    if (key.inText) return;
    if (key.key === "ArrowUp" || key.key === "ArrowDown")
      e.update(
        e.selected.get().map((n) => ({
          id: n.id,
          pitch: n.pitch + (key.key === "ArrowUp" ? 1 : -1) * (key.shift ? 12 : 1),
        })),
        "Transpose notes",
      );
    else if (key.key === "ArrowLeft" || key.key === "ArrowRight")
      e.update(
        e.selected.get().map((n) => ({
          id: n.id,
          tick:
            n.tick +
            (key.key === "ArrowRight" ? 1 : -1) * e.song.get().ppq * (e.snap.get() || 0.25),
        })),
        "Move notes",
      );
    else return;
    key.consume();
  });
  const root = cx.window.flexCol().items("stretch").justify("start").children([body, status]);
  return { root, canvas };
}
export function buildGrooveView(window: Window, options: GrooveViewOptions) {
  return mountView(window, (cx) => grooveView(cx, options));
}
