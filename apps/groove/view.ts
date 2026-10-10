// Groove's song editor. The model owns notes/history; this view only binds
// toolkit controls and the piano-roll interaction/scene to that model.
import {
  Box,
  Button,
  Input,
  Menu,
  Select,
  StatusBar,
  Style,
  Text,
  Toolbar,
  VectorCanvas,
  each,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { computed, effect, type ReadSignal } from "../../sdk/std/signal.ts";
import { Color } from "../../sdk/std/color.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { promptDialog } from "../../sdk/system/dialog.ts";
import { type Editor, noteName } from "./model.ts";
import type { Transport } from "./transport.ts";
import { createRoll } from "./piano-roll.ts";
import { INSTRUMENTS } from "./instruments.ts";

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
    });
    return new Box().flexRow().items("center").gap(4).child(new Text(label).size(13)).child(input);
  }
  const instrument = new Select(
    INSTRUMENTS.map((name, index) => ({ value: String(index), label: `${index + 1}. ${name}` })),
  )
    .ariaLabel("Instrument")
    .bindEnabled(computed(() => e.active.get()?.channel !== 9))
    .w(210)
    .bindValue(computed(() => String(e.active.get()?.program ?? 0)))
    .onChange((value) => e.instrument(Number(value)));
  const toolbar = new Toolbar()
    .gap(6)
    .child(
      new Button("Library…")
        .look("tool")
        .tooltip("Open a MIDI from your music library")
        .onClick(options.library),
    )
    .child(
      new Button()
        .look("tool")
        .icon("play")
        .ariaLabel("Play or pause")
        .tooltip("Play / pause (Space)")
        .bindPressed(t.playing)
        .onClick(() => void t.toggle()),
    )
    .child(
      new Button()
        .look("tool")
        .icon("stop")
        .ariaLabel("Stop and rewind")
        .tooltip("Stop and rewind")
        .onClick(() => {
          t.stop();
          e.cursor.set(0);
          e.page.set(0);
        }),
    )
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
    .child(new Text().size(12).opacity(0.6).text("at cursor"))
    .child(new Box().grow())
    .child(
      new Text()
        .size(14)
        .bindText(computed(() => `BEAT ${short(e.cursor.get() / e.song.get().ppq + 1)}`)),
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
                `CH ${part.channel + 1} · ${part.channel === 9 ? "Drums" : INSTRUMENTS[part.program]}`,
              )
                .size(12)
                .opacity(0.65),
            )
            .child(new Text(`${part.notes.length} notes`).size(12).opacity(0.5)),
        )
        .bindSelected(computed(() => e.active.get() === part))
        .selectedStyle(
          new Style()
            .background(Color.accent.withOpacity(0.14))
            .border(Color.accent.withOpacity(0.4)),
        )
        .onClick(() => e.pickLane(e.key(part))),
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
    new Menu("Add drum track").onClick(() => e.addTrack(true)),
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
    .child(
      new Button("Select")
        .look("tool")
        .bindPressed(computed(() => roll.tool.get() === "select"))
        .onClick(() => roll.tool.set("select")),
    )
    .child(
      new Button("Draw")
        .look("tool")
        .bindPressed(computed(() => roll.tool.get() === "draw"))
        .onClick(() => roll.tool.set("draw")),
    )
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
        .onChange((v) => e.snap.set(Number(v))),
    )
    .child(new Box().grow())
    .child(
      new Button("Oct −")
        .look("tool")
        .ariaLabel("Lower octave")
        .onClick(() => e.topPitch.set(Math.max(35, e.topPitch.get() - 12))),
    )
    .child(
      new Button("Oct +")
        .look("tool")
        .ariaLabel("Higher octave")
        .onClick(() => e.topPitch.set(Math.min(127, e.topPitch.get() + 12))),
    );
  const canvas = new VectorCanvas()
    .ariaLabel("Piano roll")
    .grow()
    .minH(260)
    .onVectorPointer(roll.pointer);
  effect(() => canvas.scene(roll.scene()));
  canvas.onRightClick((event) => {
    openContextMenu(
      event.x,
      event.y,
      new Menu().replaceItems([
        new Menu("Undo").enabled(e.history.canUndo()).onClick(() => e.history.undo()),
        new Menu("Redo").enabled(e.history.canRedo()).onClick(() => e.history.redo()),
        new Menu().separator(),
        new Menu("Copy notes").enabled(hasSelection.get()).onClick(e.copy),
        new Menu("Paste notes at cursor").onClick(e.paste),
        new Menu("Delete notes").enabled(hasSelection.get()).onClick(e.remove),
        new Menu("Select all notes").onClick(() =>
          e.selection.set(e.active.get()?.notes.map((n) => n.id) ?? []),
        ),
      ]),
      environmentOf(canvas),
    );
  });
  const navigation = new Toolbar()
    .gap(5)
    .child(
      new Button("Previous")
        .look("tool")
        .ariaLabel("Previous beats")
        .onClick(() => e.page.set(Math.max(0, e.page.get() - e.span.get()))),
    )
    .child(
      numberField(
        "First beat",
        computed(() => short(e.page.get() + 1)),
        (n) => e.page.set(n - 1),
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
        .onClick(() => e.page.set(e.page.get() + e.span.get())),
    )
    .child(new Text("Zoom").size(13))
    .child(
      new Select([4, 8, 16, 32, 64].map((n) => ({ value: String(n), label: `${n} beats` })))
        .w(95)
        .ariaLabel("Visible beats")
        .bindValue(computed(() => String(e.span.get())))
        .onChange((v) => e.span.set(Number(v))),
    )
    .child(new Box().grow())
    .child(
      new Text()
        .size(12)
        .opacity(0.65)
        .bindText(
          computed(
            () => `${Math.ceil(e.end.get() / e.song.get().ppq)} beats · ${e.song.get().ppq} PPQ`,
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
            e.selected.get().length > 1
              ? `${e.selected.get().length} notes`
              : e.selected.get()[0]
                ? noteName(e.selected.get()[0].pitch)
                : "No note",
          ),
        ),
    )
    .child(
      numberField(
        "Pitch",
        computed(() => String(e.selected.get()[0]?.pitch ?? 60)),
        (pitch) => e.update(e.selected.get().map((n) => ({ id: n.id, pitch }))),
        0,
        127,
      ),
    )
    .child(
      numberField(
        "Start beat",
        computed(() => short((e.selected.get()[0]?.tick ?? 0) / e.song.get().ppq + 1)),
        (beat) => {
          const first = e.selected.get()[0];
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
        (beats) =>
          e.update(e.selected.get().map((n) => ({ id: n.id, duration: beats * e.song.get().ppq }))),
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
        (velocity) => e.update(e.selected.get().map((n) => ({ id: n.id, velocity }))),
        1,
        127,
      ),
    );
  const body = new Box()
    .flexRow()
    .items("stretch")
    .grow()
    .minH(0)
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
  cx.window.onKey((key) => {
    if (key.inText) return;
    const mod = key.ctrl || key.meta;
    const lower = key.key.toLowerCase();
    if (mod && lower === "z") {
      if (key.shift) e.history.redo();
      else e.history.undo();
    } else if (mod && lower === "y") e.history.redo();
    else if (mod && lower === "a") e.selection.set(e.active.get()?.notes.map((n) => n.id) ?? []);
    else if (mod && lower === "c") e.copy();
    else if (mod && lower === "x") {
      e.copy();
      e.remove();
    } else if (mod && lower === "v") e.paste();
    else if (key.key === " ") void t.toggle();
    else if (key.key === "Delete" || key.key === "Backspace") e.remove();
    else if (key.key === "ArrowUp" || key.key === "ArrowDown")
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
  const root = cx.window
    .flexCol()
    .items("stretch")
    .justify("start")
    .children([toolbar, body, status]);
  return { root };
}
export function buildGrooveView(window: Window, options: GrooveViewOptions) {
  return mountView(window, (cx) => grooveView(cx, options));
}
