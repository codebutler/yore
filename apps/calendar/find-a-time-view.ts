// Buddy rows with a day strip: Calendar's Find a Time utility window.
import {
  Box,
  Button,
  Badge,
  Icon,
  Text,
  percent,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { buddies } from "../../sdk/system/presence.ts";
import {
  allAnswered,
  busyBlocks,
  laneRects,
  nextCommonFree,
  type Block,
} from "./free-busy-protocol.ts";
import { cachedAnswer, type Answer } from "./free-busy.ts";
import type { CalendarEventRecord } from "./store.ts";
import type { EditorDriver } from "./calendar-editor-window.ts";
import { addDays, startOfDay } from "./util/date.ts";
import { now } from "../../sdk/std/time.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export interface FindTimeOpts {
  editor: EditorDriver;
  me: { pubkey: string; name: string };
  getEvents: () => CalendarEventRecord[];
  ask: (pubkeys: string[], start: number, end: number) => Promise<Record<string, Answer>>;
}
export interface FindTimeHandle {
  dispose(): void;
}
const HALF = 30 * 60_000;
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dateLabel(ms: number) {
  return new Date(ms).toLocaleDateString([], {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}
export function buildFindTimeView(window: Window, opts: FindTimeOpts): FindTimeHandle {
  const initial = opts.editor.timeRange();
  let day = startOfDay(new Date(initial.dtStart)).getTime();
  let responses: Record<string, Answer> = {};
  let requestGeneration = 0;
  let disposed = false;
  const dateText = new Text().weight(700).size(15);
  const status = new Text().size(12).foreground(fg(0.65));
  const ruler = new Box().relative().mL(143).h(20);
  const lanes = new Box().flexCol().gap(7).grow().minH(0).scroll();
  const allAttendees = () =>
    opts.editor.attendees().filter((person) => person.pubkey !== opts.me.pubkey);
  const range = () => {
    const d = new Date(day);
    d.setHours(7, 0, 0, 0);
    const end = new Date(day);
    end.setHours(21, 0, 0, 0);
    return [d.getTime(), end.getTime()] as Block;
  };
  function render() {
    if (disposed) return;
    dateText.text(dateLabel(day));
    const [start, end] = range();
    ruler.replaceChildren(
      Array.from({ length: 15 }, (_, h) => {
        const label = new Text(
          h === 14 ? "9 PM" : `${String(((h + 7 - 1) % 12) + 1)}${h + 7 < 12 ? " AM" : " PM"}`,
        )
          .absolute()
          .top(0)
          .size(10)
          .foreground(fg(0.55));
        return h === 14 ? label.right(0) : label.left(percent((h / 14) * 100));
      }),
    );
    const current = opts.editor.timeRange();
    const duration = Math.max(HALF, current.dtEnd - current.dtStart);
    const currentEnd = current.dtStart + duration;
    const people = [{ pubkey: opts.me.pubkey, name: opts.me.name || "Me" }, ...allAttendees()];
    const items = people.map((person, index) => {
      const self = index === 0;
      const latest = propertyAt(responses, person.pubkey);
      const answer = self
        ? null
        : latest?.status === "no-answer"
          ? (cachedAnswer(person.pubkey, start, end) ?? latest)
          : (latest ?? cachedAnswer(person.pubkey, start, end));
      const blocks = self ? busyBlocks(opts.getEvents(), start, end) : (answer?.busy ?? []);
      const online =
        self || buddies.get().some((b) => b.pubkey === person.pubkey && b.status !== "offline");
      const label = new Box()
        .flexRow()
        .items("center")
        .gap(5)
        .w(136)
        .flexNone()
        .children([
          new Badge().dot(7).background(online ? accent() : fg(0.35)),
          new Text(person.name || person.pubkey.slice(0, 9)).ellipsis().size(12),
        ]);
      const strip = new Box()
        .relative()
        .grow()
        .h(31)
        .minW(0)
        .border(fg(0.25))
        .background(fg(0.04))
        .cursor("pointer");
      for (let h = 1; h < 14; h++)
        strip.child(
          new Box()
            .absolute()
            .left(percent((h / 14) * 100))
            .top(0)
            .bottom(0)
            .w(1)
            .background(fg(0.12))
            .noPointer(),
        );
      for (const [a, b] of laneRects(blocks, start, end))
        strip.child(
          new Box()
            .absolute()
            .left(percent(a * 100))
            .w(percent((b - a) * 100))
            .top(2)
            .bottom(2)
            .background(fg(answer?.status === "cached" ? 0.15 : 0.35))
            .noPointer(),
        );
      const overlapStart = Math.max(start, current.dtStart);
      const overlapEnd = Math.min(end, currentEnd);
      if (overlapEnd > overlapStart)
        strip.child(
          new Box()
            .absolute()
            .left(percent(((overlapStart - start) / (end - start)) * 100))
            .w(percent(((overlapEnd - overlapStart) / (end - start)) * 100))
            .top(0)
            .bottom(0)
            .border(accent())
            .noPointer(),
        );
      strip.onClick((e) => {
        const x = Math.max(0, Math.min(1, (e.clientX - e.bounds.left) / e.bounds.width));
        const selected = Math.round((start + x * (end - start)) / HALF) * HALF;
        opts.editor.setTime(selected, selected + duration);
        const busy = people.filter((p, i) => {
          const answer = propertyAt(responses, p.pubkey) ?? cachedAnswer(p.pubkey, start, end);
          const blocks = i === 0 ? busyBlocks(opts.getEvents(), start, end) : (answer?.busy ?? []);
          return blocks.some(([a, b]) => a < selected + duration && b > selected);
        });
        status.text(
          busy.length
            ? `${busy.map((p) => p.name).join(", ")} ${busy.length === 1 ? "is" : "are"} busy then`
            : `Selected ${clock(selected)}`,
        );
        render();
      });
      const state =
        answer?.status === "cached"
          ? `as of ${clock(answer.fetchedAt ?? 0)}`
          : answer?.status === "refused"
            ? "Doesn't share with you"
            : answer?.status === "no-answer"
              ? "No answer"
              : !self && !answer
                ? "Asking…"
                : "";
      return new Box()
        .flexCol()
        .gap(1)
        .children([
          new Box().flexRow().items("center").gap(7).children([label, strip]),
          new Text(state).size(10).foreground(fg(0.5)).mL(143).h(14),
        ]);
    });
    lanes.replaceChildren(items);
  }
  async function refresh() {
    const token = ++requestGeneration;
    responses = {};
    render();
    const [start] = range();
    const future = addDays(new Date(start), 14).getTime();
    try {
      const answers = await opts.ask(
        allAttendees().map((p) => p.pubkey),
        start,
        future,
      );
      if (disposed || token !== requestGeneration) return;
      responses = answers;
      render();
    } catch (error) {
      console.warn("[calendar-fb] availability request failed", error);
    }
  }
  function changeDay(offset: number) {
    day = startOfDay(addDays(new Date(day), offset)).getTime();
    void refresh();
  }
  const header = new Box()
    .flexRow()
    .items("center")
    .gap(5)
    .children([
      new Button()
        .look("tool")
        .child(new Icon("chevron-left"))
        .tooltip("Previous day")
        .onClick(() => {
          changeDay(-1);
        }),
      new Button()
        .look("tool")
        .child(new Icon("chevron-right"))
        .tooltip("Next day")
        .onClick(() => {
          changeDay(1);
        }),
      dateText,
      new Button("Today").onClick(() => {
        day = startOfDay(new Date(now())).getTime();
        void refresh();
      }),
      new Button("Next time everyone's free").onClick(async () => {
        const from = Math.max(now(), opts.editor.timeRange().dtStart);
        const base = startOfDay(new Date(from)).getTime();
        const end = addDays(new Date(base), 14).getTime();
        const answers = await opts.ask(
          allAttendees().map((p) => p.pubkey),
          base,
          end,
        );
        if (disposed) return;
        if (!allAnswered(Object.values(answers))) {
          status.text("Some people haven't shared availability yet");
          return;
        }
        const duration = Math.max(
          HALF,
          opts.editor.timeRange().dtEnd - opts.editor.timeRange().dtStart,
        );
        const blocks = [
          busyBlocks(opts.getEvents(), base, end),
          ...Object.values(answers).map((a) => a.busy),
        ];
        const next = nextCommonFree(blocks, from, duration);
        if (next === null) {
          status.text("No common free time in the next 14 days");
          return;
        }
        opts.editor.setTime(next, next + duration);
        day = startOfDay(new Date(next)).getTime();
        responses = answers;
        status.text(`Everyone is free at ${clock(next)}`);
        render();
      }),
    ]);
  window
    .flexCol()
    .fill()
    .p(10)
    .gap(5)
    .background(bgWindow())
    .foreground(fg())
    .children([header, ruler, lanes, status]);
  const view = mountView(window, () => ({ root: window }));
  const offAttendees = opts.editor.onAttendeesChange(() => void refresh());
  const offBuddies = buddies.on(() => {
    render();
  });
  void refresh();
  return {
    dispose() {
      disposed = true;
      requestGeneration++;
      offAttendees();
      offBuddies();
      view.dispose();
    },
  };
}
