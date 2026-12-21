// signon-view.ts — the Buzz Sign On window (toolkit). Screen-name field + Sign
// On button, a status line + indeterminate progress bar during connect, and an
// error banner on failure. The multi-step connect flow (ensureOnline → joinLobby
// with staged status beats) lives in index.ts, which drives this view's
// setStatus/setError/setBusy handle.

import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Icon,
  Input,
  accentColor as accent,
  foregroundColor as fg,
  percent,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";

export interface SignonOpts {
  onSignOn: (name: string) => unknown;
  initialName: string;
}

export interface SignonHandle {
  root: Window;
  dispose(): void;
  setStatus(text: string): void;
  setError(text: string): void;
  setBusy(busy: boolean): void;
  getName(): string;
  setName(name: string): void;
  focus(): void;
  reset(): void;
}

export function buildSignonView(window: Window, opts: SignonOpts): SignonHandle {
  const { handle: h, dispose } = mountView(window, (cx) => signonView(cx, window, opts));
  return {
    root: h.root,
    dispose,
    setStatus: h.setStatus,
    setError: h.setError,
    setBusy: h.setBusy,
    getName: h.getName,
    setName: h.setName,
    focus: h.focus,
    reset: h.reset,
  };
}

interface Internal {
  root: Window;
  setStatus(this: void, text: string): void;
  setError(this: void, text: string): void;
  setBusy(this: void, busy: boolean): void;
  getName(this: void): string;
  setName(this: void, name: string): void;
  focus(this: void): void;
  reset(this: void): void;
}

function signonView(cx: ViewCx, window: Window, opts: SignonOpts): Internal {
  void cx;
  const mobile = isMobile();
  const name = signal(opts.initialName || "");
  const status = signal("");
  const error = signal("");
  const busy = signal(false);

  const nameInput = new Input()
    .wFull()
    .flexNone()
    .value(name.get())
    .onInput((v) => {
      name.set(v);
    })
    .onEnter(() => {
      // Input's Enter notification ignores returned work; the Button below
      // already observes it. Keep the owner from before the callback runs.
      const owner = mountedEnvironmentOf(window);
      const completion = opts.onSignOn(name.get().trim());
      if (completion instanceof Promise) {
        if (owner) owner.retirement.own(completion);
        else
          void completion.catch(async (error: unknown) => {
            const logger: { error(...args: unknown[]): unknown } = console;
            try {
              await logger.error("[buzz] sign-on failed:", error);
            } catch {
              /* diagnostic only */
            }
          });
      }
    });
  nameInput.bindEnabled(computed(() => !busy.get()));

  const logo = new Box()
    .flexNone()
    .flexCol()
    .items("center")
    .justify("center")
    .padX(12)
    .padY(20)
    .background(accent(0.06))
    .borderBottom(accent(0.3))
    .foreground(accent(0.9))
    .child(new Icon("buzz").w(96).h(96))
    .child(
      new Text()
        .style("inline")
        .mT(12)
        .size(14)
        .letterSpacing(0.06)
        .foreground(fg(0.75))
        .text("BUZZ"),
    );

  const field = new Box()
    .flexCol()
    .gap(4)
    .child(
      new Text()
        .style("inline")
        .size(12)
        .uppercase()
        .letterSpacing(0.05)
        .foreground(fg(0.55))
        .text("Screen Name"),
    )
    .child(nameInput);

  const statusLine = new Text()
    .style("inline")
    .size(12)
    .italic()
    .foreground(accent(0.9))
    .bindVisible(computed(() => !!status.get()))
    .bindText(status);

  const progress = new Box()
    .h(6)
    .background(accent(0.06))
    .border(accent(0.3))
    .relative()
    .clip()
    .bindVisible(busy)
    .child(new Box().absolute().top(0).bottom(0).left(0).w(percent(100)).background(accent(0.4)));

  const errorBox = new Box()
    .size(13)
    .foreground(fg(0.9))
    .background(accent(0.06))
    .border(accent(0.3))
    .padX(7)
    .padY(5)
    .bindVisible(computed(() => !!error.get()))
    .child(new Text().style("inline").bindText(error));

  const form = new Box()
    .flexCol()
    .gap(10)
    .padX(14)
    .padT(14)
    .padB(4)
    .child(field)
    .child(statusLine)
    .child(progress)
    .child(errorBox);

  const goBtn = new Button()
    .padX(14)
    .bindText(computed(() => (busy.get() ? "Signing on…" : "SIGN ON")))
    .onClick(() => opts.onSignOn(name.get().trim()));
  goBtn.bindEnabled(computed(() => !busy.get()));
  if (mobile) {
    nameInput.minH(40);
    goBtn.minH(42).wFull();
  }

  const actions = new Box().flexRow().justify("end").padX(14).padT(8).padB(14).child(goBtn);

  const root = window;
  if (mobile) {
    const card = new Box()
      .wFull()
      .maxW(360)
      .flexCol()
      .border(accent(0.3))
      .child(logo)
      .child(form)
      .child(actions);
    root.fill().flexCol().items("center").justify("center").padX(16).padY(16).scrollY().child(card);
  } else {
    root.w(220).child(logo).child(form).child(actions);
  }

  return {
    root,
    setStatus: (t) => {
      status.set(t || "");
    },
    setError: (t) => {
      error.set(t || "");
    },
    setBusy: (b) => {
      busy.set(b);
    },
    getName: () => name.get(),
    setName: (n) => {
      name.set(n);
      nameInput.value(n);
    },
    focus: () => setTimeout(() => nameInput.focus(), 80),
    reset: () => {
      status.set("");
      error.set("");
      busy.set(false);
    },
  };
}
