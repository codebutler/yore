// Cards view — Windows 1.0 Cardfile-style rolodex, built on the sdk/gui
// toolkit. Toolbar (prev/next/jump-to-letter/add/delete) + a fixed-width
// left card list (SelectList) + a right "paper card" editor (title + Buzz/
// Mail pubkey links + notes + action buttons). The model lives in store.ts;
// this file only builds widgets and wires signals to it.

import {
  Window,
  Box,
  Label,
  Button,
  Input,
  TextArea,
  Toolbar,
  ToolButton,
  Icon,
  SelectList,
  SplitView,
  Dot,
  signal,
  computed,
  effect,
  accent,
  fg,
  bgWindow,
  success,
  danger,
  type SelectListItem,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";

import {
  type Card,
  loadAll,
  getAllSync,
  sortedDeck,
  getCard,
  onChange,
  addCard,
  deleteCard,
  updateCardField,
  updatePubkeyField,
  normalizePubkey,
  isOnline,
  refreshOnlineRoster,
  jumpToLetter,
  navigateId,
} from "./store.ts";
import { loadAppModule } from "../../app-registry.ts";

export interface CardsView {
  focusTitle(): void;
  selectCard(id: string): void;
  dispose(): void;
}

function onlineDot(tracked: () => boolean, online: () => boolean): Dot {
  return new Dot(10)
    .bindStyle(
      "display",
      computed(() => (tracked() ? "block" : "none")),
    )
    .bindColor(computed(() => (online() ? success(0.95) : fg(0.25))))
    .bindRing(computed(() => (online() ? success(0.5) : fg(0.15))));
}

function cardsView(cx: ViewCx): {
  root: Window;
  focusTitle: () => void;
  selectCard: (id: string) => void;
} {
  const deck = signal<Card[]>([]);
  const activeId = signal<string | null>(null);
  const refresh = (): void => {
    deck.set(getAllSync().slice());
    if (!getCard(activeId.get())) {
      const first = sortedDeck(getAllSync())[0];
      activeId.set(first ? first.id : null);
    }
  };
  const activeCard = computed(() => getCard(activeId.get()));

  const listItems = computed<SelectListItem<string>[]>(() =>
    sortedDeck(deck.get()).map((c) => ({
      id: c.id,
      label: (c.title || "").trim() || "(untitled)",
      leading: c.buddiesPubkey
        ? new Dot(7).bindColor(
            computed(() => (isOnline(c.buddiesPubkey) ? success(0.95) : fg(0.25))),
          )
        : undefined,
    })),
  );

  function selectCard(id: string): void {
    activeId.set(id);
  }
  function navigate(dir: 1 | -1): void {
    const next = navigateId(activeId.get(), dir);
    if (next) activeId.set(next);
  }
  cx.action("nav-prev", () => navigate(-1));
  cx.action("nav-next", () => navigate(1));
  cx.action("add-card", () => {
    const card = addCard(activeId.get());
    activeId.set(card.id);
    titleInput.focus();
  });
  cx.action("delete-card", () => {
    const id = activeId.get();
    if (!id) return;
    const next = deleteCard(id);
    if (next) activeId.set(next);
  });
  cx.bindKeys({
    pageup: "nav-prev",
    pagedown: "nav-next",
    "[": "nav-prev",
    "]": "nav-next",
  });

  // ── toolbar ──
  const jumpInput = new Input({ bare: true })
    .cls("yore-input-flat")
    .w(110)
    .size(15)
    .maxLen(1)
    .attr("spellcheck", "false")
    .attr("autocomplete", "off")
    .placeholder("Jump to letter…")
    .onInput((v) => {
      const ch = (v || "").slice(0, 1);
      if (!ch) return;
      const hit = jumpToLetter(ch);
      if (hit) selectCard(hit);
    });
  jumpInput.on("keydown", (e) => {
    const ke = e as Event & { key: string };
    if (ke.key === "Enter") {
      jumpInput.clear();
      e.preventDefault();
    }
  });
  const toolbar = new Toolbar()
    .gap(6)
    .p(6)
    .child(
      new ToolButton()
        .tooltip("Previous card")
        .child(new Icon("chevron-left"))
        .onClick(() => cx.dispatch("nav-prev")),
    )
    .child(
      new ToolButton()
        .tooltip("Next card")
        .child(new Icon("chevron-right"))
        .onClick(() => cx.dispatch("nav-next")),
    )
    .child(jumpInput)
    .child(new Box().grow())
    .child(new ToolButton("Add Card").onClick(() => cx.dispatch("add-card")))
    .child(new ToolButton("Delete Card").onClick(() => cx.dispatch("delete-card")));

  // ── list pane ── (width/divider come from the SplitView below)
  const listPane = new Box()
    .minW(0)
    .scrollY()
    .cls("yore-scroll-thin")
    .bg(accent(0.03))
    .boxBorder()
    .child(
      new SelectList(listItems, activeId, {
        onChange: selectCard,
        empty: "(no cards)",
      })
        .padY(4)
        .size(16),
    );

  // ── editor pane ──
  const hasCard = computed(() => activeCard.get() != null);
  const hasBuddies = computed(() => !!activeCard.get()?.buddiesPubkey);
  const hasMail = computed(() => !!activeCard.get()?.mailPubkey);

  // The classic `.cards-title` rule (26px Bitcount Single Ink, no border,
  // transparent bg) never painted: base.css's `input[type="text"]` selector
  // (0-1-1) out-specifies the class (0-1-0) on every overlapping property, so
  // the title really rendered the base 14px VT323 bordered-input face. Only
  // `.cards-title:focus{outline:none}` won its tie (equal specificity, later
  // in the cascade) — mirrored below. See gui-apps.md "Port what PAINTED".
  const titleInput = new Input({ bare: true })
    .grow()
    .minW(0)
    .boxBorder()
    .size(14)
    .letterSpacing(0.03)
    .padX(6)
    .padY(4)
    .color(fg(0.9))
    .bg("var(--bg-input)")
    .border(accent(0.4))
    .focusStyle((s) => s.outline("none"))
    .bindStyle(
      "color",
      computed(() => (hasCard.get() ? fg(0.9) : fg(0.4))),
    )
    .attr("spellcheck", "false")
    .placeholder("Title")
    .bindAttr(
      "disabled",
      computed(() => (hasCard.get() ? null : "")),
    )
    .onInput((v) => {
      const id = activeId.get();
      if (id) updateCardField(id, "title", v);
    });

  const dot = onlineDot(
    () => hasBuddies.get(),
    () => isOnline(activeCard.get()?.buddiesPubkey),
  );
  dot.own(
    effect(() => {
      dot.tooltip(isOnline(activeCard.get()?.buddiesPubkey) ? "online" : "offline");
    }),
  );

  const titleRow = new Box()
    .borderBottom(accent(0.4), 1, "dashed")
    .focusWithin((s) => s.borderBottom(accent(0.8), 1, "dashed"))
    .flexRow()
    .gap(8)
    .mB(8)
    .padT(4)
    .padX(4)
    .padB(6)
    .child(dot)
    .child(titleInput);

  function linkRow(
    label: string,
    field: "buddiesPubkey" | "mailPubkey",
  ): { row: Box; input: Input } {
    // Same dead-CSS trap as the title: `.cards-link`'s border/bg/padding lose
    // to base.css's `input[type="text"]` (0-1-1 beats the class's 0-1-0), so
    // the link fields really painted the base bordered-input face — only
    // radius/flex (properties base doesn't set) and the focus/invalid/
    // disabled pseudo-class rules (which tie base on specificity and win the
    // cascade as the later sheet) came from `.cards-link`.
    const input = new Input({ bare: true })
      .grow()
      .minW(0)
      .boxBorder()
      .size(14)
      .letterSpacing(0.03)
      .padX(6)
      .padY(4)
      .border(accent(0.4))
      .bg("var(--bg-input)")
      .color(fg(0.9))
      .rounded(3)
      .focusStyle((s) => s.outline("none").border(accent(0.8)))
      .bindStyle(
        "color",
        computed(() => (hasCard.get() ? fg(0.9) : fg(0.4))),
      )
      .attr("spellcheck", "false")
      .attr("autocomplete", "off")
      .placeholder("64 hex characters")
      .bindAttr(
        "disabled",
        computed(() => (hasCard.get() ? null : "")),
      )
      .onInput((v) => {
        const id = activeId.get();
        if (!id) return;
        const ok = updatePubkeyField(id, field, v);
        input.border(ok ? accent(0.4) : danger(0.7));
      })
      .on("blur", () => {
        const id = activeId.get();
        const card = getCard(id);
        if (!id || !card) return;
        input.value(normalizePubkey(card[field]));
        input.border(accent(0.4));
      });
    const row = new Box()
      .flexRow()
      .gap(8)
      .mY(2)
      .padX(4)
      .child(new Label().w(56).flexNone().size(14).color(fg(0.6)).text(label))
      .child(input);
    return { row, input };
  }
  const buddiesLink = linkRow("Buzz", "buddiesPubkey");
  const mailLink = linkRow("Mail", "mailPubkey");

  const textArea = new TextArea()
    .grow()
    .mT(6)
    .padX(4)
    .padY(6)
    .noBorder()
    .bg("transparent")
    .color(fg(0.9))
    .size(16)
    .lineHeight(1.35)
    .resize("none")
    .focusStyle((s) => s.outline("none"))
    .attr("spellcheck", "false")
    .placeholder("Notes…")
    .onInput((v) => {
      const id = activeId.get();
      if (id) updateCardField(id, "body", v);
    });

  function actionButton(label: string): Button {
    return new Button(label)
      .minW(0)
      .size(14)
      .padX(10)
      .padY(3)
      .border(accent(0.45))
      .bg("var(--bg-window)")
      .color(fg(0.9))
      .rounded(3)
      .hover((b) => b.bg(accent(0.18)));
  }
  const mailBtn = actionButton("Send Mail")
    .bindDisabled(computed(() => !hasMail.get()))
    .onClick(() => void sendMailAction());
  const chatBtn = actionButton("Chat (live)")
    .bindDisabled(computed(() => !hasBuddies.get()))
    .onClick(() => void openChatAction());
  const dmBtn = actionButton("Message")
    .bindDisabled(computed(() => !(hasBuddies.get() || hasMail.get())))
    .onClick(() => void openDmAction());
  const copyBBtn = actionButton("Copy Buzz")
    .bindDisabled(computed(() => !hasBuddies.get()))
    .onClick(() => void copyAction(copyBBtn, "buddiesPubkey"));
  const copyMBtn = actionButton("Copy Mail")
    .bindDisabled(computed(() => !hasMail.get()))
    .onClick(() => void copyAction(copyMBtn, "mailPubkey"));

  async function sendMailAction(): Promise<void> {
    const card = activeCard.get();
    if (!card?.mailPubkey) return;
    const mod = await loadAppModule("mail");
    if (!mod.isVisible?.()) await mod.show?.();
    await mod.openCompose?.({ to: card.mailPubkey, toName: card.title || "" });
  }
  async function openChatAction(): Promise<void> {
    const card = activeCard.get();
    if (!card?.buddiesPubkey) return;
    const mod = await loadAppModule("buzz");
    if (!mod.isVisible?.()) await mod.show?.();
    mod.openIm?.(card.buddiesPubkey);
  }
  async function openDmAction(): Promise<void> {
    const card = activeCard.get();
    const pk = card?.buddiesPubkey || card?.mailPubkey;
    if (!pk) return;
    const mod = await loadAppModule("chirp");
    if (!mod.isVisible?.()) await mod.show?.();
    await (mod as { openDm?: (pk: string) => Promise<void> }).openDm?.(pk);
  }
  async function copyAction(btn: Button, field: "buddiesPubkey" | "mailPubkey"): Promise<void> {
    const card = activeCard.get();
    const pk = card?.[field];
    if (!pk) return;
    const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
    try {
      await nav.clipboard?.writeText(pk);
    } catch (e) {
      console.warn("[cards] clipboard:", e);
      return;
    }
    btn.text("Copied!").disabled(true);
    setTimeout(() => {
      btn.text(field === "buddiesPubkey" ? "Copy Buzz" : "Copy Mail").disabled(false);
    }, 1200);
  }

  const actionsRow = new Box()
    .flexRow()
    .flexWrap("wrap")
    .gap(8)
    .mT(8)
    .child(mailBtn)
    .child(chatBtn)
    .child(dmBtn)
    .child(copyBBtn)
    .child(copyMBtn);

  const cardBox = new Box()
    .flexCol()
    .fill()
    .minH(220)
    .p(0)
    .padT(12)
    .padX(14)
    .padB(12)
    .boxBorder()
    // A faint fg wash over the window bg — the "paper card" face. (This used
    // to reference the nonexistent `--c-bg` token, which invalidated the whole
    // background declaration; `bgWindow()` is the real token. Opaque is right:
    // nothing meaningful sits under the card, so a 95% wash would paint
    // identically.)
    .bg(`linear-gradient(${fg(0.04)}, ${fg(0.04)}), ${bgWindow()}`)
    .border(accent(0.35))
    .rounded(6)
    .shadow(`0 1px 0 ${fg(0.05)}, 0 4px 12px rgb(0 0 0 / 0.18)`)
    .child(titleRow)
    .child(buddiesLink.row)
    .child(mailLink.row)
    .child(textArea)
    .child(actionsRow);

  const editorPane = new Box()
    .grow()
    .minW(0)
    .scrollY()
    .p(14)
    // Window background (the old `rgb(var(--c-bg) / 0.4)` referenced a token
    // that doesn't exist — the style was dead and the pane showed the
    // Window's own bgWindow anyway, so the opaque token preserves the look).
    .bg(bgWindow())
    .child(cardBox);

  const split = new SplitView(listPane, editorPane, {
    persistKey: "cards.list.w",
    min: 120,
    max: 360,
    defaultPx: 180,
  })
    .grow()
    .minH(0);

  const win = new Window(cx.chrome).fill().bg(bgWindow()).color(fg()).child(toolbar).child(split);

  // Reflect the active card into the editor fields whenever the store
  // changes. `changedCard` gates the title/notes writeback: within the SAME
  // card, only write back a field that doesn't already hold the value (a
  // value-equality guard, since this toolkit's inputs don't expose focus
  // state directly) so an in-progress keystroke's caret isn't disturbed;
  // switching cards always repaints every field.
  let lastCardId: string | null | undefined;
  function syncEditor(): void {
    const card = activeCard.get();
    const changedCard = card?.id !== lastCardId;
    lastCardId = card?.id ?? null;
    if (!card) {
      titleInput.value("");
      textArea.value("");
      buddiesLink.input.value("");
      mailLink.input.value("");
      return;
    }
    if (changedCard || titleInput.getValue() !== (card.title || "")) {
      titleInput.value(card.title || "");
    }
    if (changedCard || textArea.getValue() !== (card.body || "")) {
      textArea.value(card.body || "");
    }
    if (changedCard) {
      buddiesLink.input.value(card.buddiesPubkey || "");
      mailLink.input.value(card.mailPubkey || "");
    }
  }
  onCleanup(
    onChange(() => {
      refresh();
      syncEditor();
    }),
  );
  loadAll().then(() => {
    refresh();
    syncEditor();
    refreshOnlineRoster();
  });

  return {
    root: win,
    focusTitle: () => titleInput.focus(),
    selectCard,
  };
}

export function buildCardsView(chrome: WindowChrome): CardsView {
  const { focusTitle, selectCard, dispose } = mountView(chrome, cardsView);
  return { focusTitle, selectCard, dispose };
}
