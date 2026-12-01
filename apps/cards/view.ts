// Cards view — Windows 1.0 Cardfile-style rolodex, built on the sdk/gui
// toolkit. Toolbar slot (prev/next/jump-to-letter/add/delete) + a fixed-width
// left card list (ListView) + a right "paper card" editor (title + Buzz/
// Mail pubkey links + notes + action buttons). The model lives in store.ts;
// this file only builds widgets and wires signals to it.

import {
  Box,
  Button,
  Input,
  TextArea,
  Command,
  ToolbarItem,
  SplitView,
  signal,
  computed,
  effect,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  dangerColor as danger,
  successColor as success,
  inputColor,
  transparentColor as transparent,
  rgbColor as rgb,
  type ListViewItem,
  type Window,
  Style,
  Text,
  ListView,
  Badge,
} from "../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";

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
import { loadAppModule } from "../../sdk/system/apps.ts";
import { itemAt } from "../../sdk/std/array.ts";

export interface CardsView {
  focusTitle(): void;
  selectCard(id: string): void;
  dispose(): void;
}

function onlineDot(tracked: () => boolean, online: () => boolean): Badge {
  return new Badge()
    .dot(10)
    .bindHidden(computed(() => !tracked()))
    .bindLight(computed(() => (online() ? success(0.95) : fg(0.25))))
    .bindRing(computed(() => (online() ? success(0.5) : fg(0.15))));
}

function cardsView(cx: ViewCx): {
  root: Window;
  focusTitle: () => void;
  selectCard: (id: string) => void;
} {
  const retirement = mountedEnvironmentOf(cx.window)?.retirement;
  const ownCompletion = (completion: Promise<unknown>): void => {
    if (retirement) retirement.own(completion);
    else
      completion.catch((error: unknown) => {
        console.error("[cards] loading failed:", error);
      });
  };
  const deck = signal<Card[]>([]);
  const activeId = signal<string | null>(null);
  const refresh = (): void => {
    deck.set(getAllSync().slice());
    if (!getCard(activeId.get())) {
      const first = itemAt(sortedDeck(getAllSync()), 0);
      activeId.set(first ? first.id : null);
    }
  };
  const activeCard = computed(() => getCard(activeId.get()));

  const listItems = computed<ListViewItem<string>[]>(() =>
    sortedDeck(deck.get()).map((c) => ({
      id: c.id,
      label: (c.title || "").trim() || "(untitled)",
      leading: c.buddiesPubkey
        ? new Badge()
            .dot(7)
            .bindLight(computed(() => (isOnline(c.buddiesPubkey) ? success(0.95) : fg(0.25))))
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
  const cards = [
    new Command("cards.previous", "Previous Card")
      .icon("chevron-left")
      .group("Cards")
      .shortcut("pageup", "[")
      .onRun(() => {
        navigate(-1);
      }),
    new Command("cards.next", "Next Card")
      .icon("chevron-right")
      .group("Cards")
      .shortcut("pagedown", "]")
      .onRun(() => {
        navigate(1);
      }),
    new Command("cards.add", "Add Card").group("Cards").onRun(() => {
      const card = addCard(activeId.get());
      activeId.set(card.id);
      titleInput.focus();
    }),
    new Command("cards.delete", "Delete Card").group("Cards").onRun(() => {
      const id = activeId.get();
      if (!id) return;
      const next = deleteCard(id);
      if (next) activeId.set(next);
    }),
  ];
  for (const command of cards) cx.window.addCommand(command);
  cx.window.titleCommands([]);

  // ── toolbar ──
  const jumpInput = new Input({ bare: true })
    .flat()
    .w(110)
    .size(15)
    .maxLen(1)
    .spellcheck(false)
    .autocomplete("off")
    .placeholder("Jump to letter…")
    .onInput((v) => {
      const ch = (v || "").slice(0, 1);
      if (!ch) return;
      const hit = jumpToLetter(ch);
      if (hit) selectCard(hit);
    });
  jumpInput.onKeys((event) => {
    if (event.kind === "down" && event.key === "Enter") {
      jumpInput.clear();
      event.preventDefault();
      return;
    }
  });
  cx.window.addToolbarItem(new ToolbarItem("cards.jump", "Jump to Letter").content(jumpInput));
  cx.window.toolbar(
    ["cards.previous", "cards.next", "cards.jump", "flexible-space", "cards.add", "cards.delete"],
    { id: "main" },
  );

  // ── list pane ── (width/divider come from the SplitView below)
  const listPane = new Box()
    .flexCol()
    .minW(0)
    .minH(0)
    .background(accent(0.03))
    .boxBorder()
    .child(
      new ListView<string>()
        .noBorder()
        .bindRows(listItems)
        .bindValue(activeId)
        .onChange((id) => {
          if (typeof id === "string") selectCard(id);
        })
        .empty("(no cards)")
        .padY(4)
        .size(16)
        .grow()
        .minH(0)
        .thinScrollbar(),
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
  // in the cascade). See gui-apps.md "Port what PAINTED". Focus now shows the
  // desktop's focus ring, like every other field.
  const titleInput = new Input({ bare: true })
    .grow()
    .minW(0)
    .boxBorder()
    .size(14)
    .letterSpacing(0.03)
    .padX(6)
    .padY(4)
    .foreground(fg(0.9))
    .background(inputColor())
    .border(accent(0.4))
    .focusStyle(new Style().focusRing())
    .bindForeground(computed(() => (hasCard.get() ? fg(0.9) : fg(0.4))))
    .spellcheck(false)
    .placeholder("Title")
    .bindEnabled(computed(() => hasCard.get()))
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
    .focusWithin(new Style().borderBottom(accent(0.8), 1, "dashed"))
    .flexRow()
    .gap(8)
    .mB(8)
    .padT(4)
    .padX(4)
    .padB(6);
  titleRow.child(dot).child(titleInput);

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
      .background(inputColor())
      .foreground(fg(0.9))
      .rounded(3)
      .focusStyle(new Style().focusRing())
      .bindForeground(computed(() => (hasCard.get() ? fg(0.9) : fg(0.4))))
      .spellcheck(false)
      .autocomplete("off")
      .placeholder("64 hex characters")
      .bindEnabled(computed(() => hasCard.get()))
      .onInput((v) => {
        const id = activeId.get();
        if (!id) return;
        const ok = updatePubkeyField(id, field, v);
        input.border(ok ? accent(0.4) : danger(0.7));
      })
      .onBlur(() => {
        const id = activeId.get();
        const card = getCard(id);
        if (!id || !card) return;
        input.value(normalizePubkey(card[field]));
        input.border(accent(0.4));
      });
    const row = new Box()
      .flexRow()
      .gap(8)
      .marginY(2)
      .padX(4)
      .child(new Text().w(56).flexNone().size(14).foreground(fg(0.6)).text(label))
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
    .background(transparent())
    .foreground(fg(0.9))
    .size(16)
    .lineHeight(1.35)
    .resize("none")
    .focusStyle(new Style().focusRing())
    .spellcheck(false)
    .placeholder("Notes…")
    .onInput((v) => {
      const id = activeId.get();
      if (id) updateCardField(id, "body", v);
    });

  function actionButton(label: string): Button {
    return new Button()
      .text(label)
      .minW(0)
      .size(14)
      .padX(10)
      .padY(3)
      .border(accent(0.45))
      .background(bgWindow())
      .foreground(fg(0.9))
      .rounded(3)
      .hover(new Style().background(accent(0.18)));
  }
  const mailBtn = actionButton("Send Mail")
    .bindEnabled(computed(() => hasMail.get()))
    .onClick(() => void sendMailAction());
  const chatBtn = actionButton("Chat (live)")
    .bindEnabled(computed(() => hasBuddies.get()))
    .onClick(() => void openChatAction());
  const dmBtn = actionButton("Message")
    .bindEnabled(computed(() => hasBuddies.get() || hasMail.get()))
    .onClick(() => void openDmAction());
  const copyBBtn = actionButton("Copy Buzz")
    .bindEnabled(computed(() => hasBuddies.get()))
    .onClick(() => void copyAction(copyBBtn, "buddiesPubkey"));
  const copyMBtn = actionButton("Copy Mail")
    .bindEnabled(computed(() => hasMail.get()))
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
    try {
      const navigatorValue: unknown = Reflect.get(globalThis, "navigator");
      const clipboard: unknown =
        typeof navigatorValue === "object" && navigatorValue !== null
          ? Reflect.get(navigatorValue, "clipboard")
          : undefined;
      if (typeof clipboard !== "object" || clipboard === null || !("writeText" in clipboard))
        throw new Error("Clipboard unavailable");
      const writeText = clipboard.writeText;
      if (typeof writeText !== "function") throw new Error("Clipboard unavailable");
      await writeText.call(clipboard, pk);
    } catch (e) {
      console.warn("[cards] clipboard:", e);
      return;
    }
    btn.text("Copied!").enabled(false);
    setTimeout(() => {
      btn.text(field === "buddiesPubkey" ? "Copy Buzz" : "Copy Mail").enabled(true);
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
    .background(bgWindow())
    .linearGradient(180, [{ color: fg(0.04) }, { color: fg(0.04) }])
    .border(accent(0.35))
    .rounded(6)
    .shadows([
      { color: fg(0.05), offsetX: 0, offsetY: 1, blur: 0, spread: 0 },
      { color: rgb(0, 0, 0, 0.18), offsetX: 0, offsetY: 4, blur: 12, spread: 0 },
    ])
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
    .background(bgWindow())
    .child(cardBox);

  const split = new SplitView(listPane, editorPane, {
    persistKey: "cards.list.w",
    min: 120,
    max: 360,
    defaultPx: 180,
  });

  const win = cx.window;
  win.fill().background(bgWindow()).foreground(fg()).child(split);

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
  // Selection is view-local state, so it does not emit a store change. Keep
  // the editor synchronized directly with that retained signal as well as
  // with external/store updates below.
  onCleanup(
    effect(() => {
      activeId.get();
      syncEditor();
    }),
  );
  onCleanup(
    onChange(() => {
      refresh();
      syncEditor();
    }),
  );
  ownCompletion(
    loadAll().then(() => {
      refresh();
      syncEditor();
      ownCompletion(refreshOnlineRoster());
    }),
  );

  return {
    root: win,
    focusTitle: () => titleInput.focus(),
    selectCard,
  };
}

export function buildCardsView(window: Window): CardsView {
  const {
    handle: { focusTitle, selectCard },
    dispose,
  } = mountView(window, cardsView);
  return { focusTitle, selectCard, dispose };
}
