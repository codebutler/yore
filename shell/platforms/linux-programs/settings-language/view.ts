// The language the computer's programs speak and the formats they write in.
// systemd-localed keeps both; a program reads them as it starts, from its login.
import { environmentOf } from "../../../../sdk/gui/environment.ts";
import {
  Box,
  Button,
  computed,
  foregroundColor as fg,
  Frame,
  openQuickOpen,
  signal,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { systemLocaleHost, type SystemLocale } from "../../../../sdk/platform/system-locale.ts";
import type { ReadSignal } from "../../../../sdk/std/signal.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import { note, PANEL_WIDTH, rows } from "../panel-parts.ts";
import { formatsSample, localeName } from "./names.ts";

export function buildLanguageView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, languageView);
  return { dispose };
}

function languageView(cx: ViewCx): { root: Window } {
  const { window: win } = cx;
  const over = new AbortController();
  onCleanup(() => {
    over.abort();
  });
  const host = systemLocaleHost();
  /** Undefined until it answers. */
  const now = signal<SystemLocale | null | undefined>(host ? undefined : null);
  if (host)
    onCleanup(
      host.follow((locale) => {
        now.set(locale);
      }),
    );
  const busy = signal(false);
  const ready = computed(() => !busy.get() && Boolean(now.get()));
  const say = (text: string) =>
    void alertDialog(text, { title: "Language", parent: win, signal: over.signal });

  const set = (change: Partial<SystemLocale>) => {
    const from = now.get();
    if (!host || !from) return;
    busy.set(true);
    host
      .set({ language: from.language, formats: from.formats, ...change })
      .catch((error: unknown) => {
        console.error("[language]", error);
        say(`It was not changed. ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        busy.set(false);
      })
      .catch(() => {});
  };

  const pick = (what: string, held: ReadSignal<string>, picked: (locale: string) => void) => {
    const button = new Button("Choose…").minW(0).ariaLabel(`Choose the ${what}`).bindEnabled(ready);
    return button.onClick(() => {
      host
        ?.choices()
        .then((all) => {
          if (over.signal.aborted) return;
          openQuickOpen(
            {
              anchor: win.measure(),
              placeholder: "Language or country",
              empty: "No such language",
              width: PANEL_WIDTH,
              items: all
                .map((id) => ({ id, ...localeName(id) }))
                .sort((a, b) => a.label.localeCompare(b.label))
                .map(({ id, label, own }) => ({ id, label, detail: own })),
            },
            environmentOf(button),
          ).onPick(({ id }) => {
            if (id !== held.get()) picked(id);
          });
        })
        .catch((error: unknown) => {
          console.error("[language] no list", error);
          say("The computer's list of languages cannot be read.");
        });
    });
  };
  const named = (locale: ReadSignal<string>) =>
    new Text()
      .size(16)
      .grow()
      .minW(0)
      .nowrap()
      .ellipsis()
      .bindText(computed(() => (locale.get() ? localeName(locale.get()).label : "")));
  const line = (...parts: readonly (Text | Button)[]) => {
    const box = new Box().flexRow().items("center").gap(8);
    for (const part of parts) box.child(part);
    return box;
  };

  const language = computed(() => now.get()?.language ?? "");
  const formats = computed(() => now.get()?.formats ?? "");
  const has = computed(() => now.get() !== null);
  return {
    root: win
      .title("Language")
      .flexCol()
      .gap(12)
      .p(12)
      .child(note("The computer's language cannot be set from here.").bindHidden(has))
      .child(
        new Frame()
          .section("languages", "Language")
          .bindVisible(has)
          .child(
            rows(
              line(
                named(language),
                pick("language", language, (id) => {
                  // Formats that went with the language go on with it.
                  const together = language.get() === formats.get();
                  set({ language: id, ...(together ? { formats: id } : {}) });
                }),
              ),
              note(
                "What your programs speak, where they know it. Yore itself speaks English for now.",
              ),
            ),
          ),
      )
      .child(
        new Frame()
          .section("calendar", "Formats")
          .bindVisible(has)
          .child(
            rows(
              line(
                named(formats),
                pick("formats", formats, (id) => {
                  set({ formats: id });
                }),
              ),
              new Text()
                .size(14)
                .foreground(fg(0.85))
                .lineHeight(1.3)
                .preWrap()
                .bindText(
                  computed(() => (formats.get() ? formatsSample(formats.get(), new Date()) : "")),
                ),
              note("Dates, numbers, money, measures and the size of paper."),
            ),
          ),
      )
      .child(
        note("")
          .bindVisible(has)
          .bindText(
            computed(() =>
              busy.get()
                ? "One moment: a language that was not used here before is set up first."
                : now.get()?.fromNextLogin
                  ? "Log off and on again: your programs go by it from then on."
                  : "Everybody on this computer has the same. A change is there from the next login on.",
            ),
          ),
      ),
  };
}
