// Chopper's complete retained window tree. The simulation driver owns game
// state and drawing; this view owns every visible control and exposes only
// semantic values/actions. No native host or mixed retained/DOM subtree exists.

import { mountView } from "../../../sdk/gui/view.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RCanvas as Canvas } from "../../../sdk/gui/widgets/canvas.ts";
import { RButton as Button } from "../../../sdk/gui/widgets/button.ts";
import { RToolButton as ToolButton } from "../../../sdk/gui/widgets/tool-button.ts";
import { RToolbar as Toolbar } from "../../../sdk/gui/widgets/toolbar.ts";
import { RStatusBar as StatusBar } from "../../../sdk/gui/widgets/status-bar.ts";
import { RIcon as Icon } from "../../../sdk/gui/widgets/icon.ts";
import { RSpan as Span } from "../../../sdk/gui/widgets/span.ts";
import {
  fr,
  percent,
  px,
  rAccent,
  rBackground,
  rForeground,
  rTransparent,
  rWindow,
} from "../../../sdk/gui/widgets/widget.ts";
import type { LobbyHost } from "./lobby.ts";

const ORDER_ROWS = [
  ["infantry", "1", "Infantry", 5],
  ["engineer", "2", "Engineer", 5],
  ["missile-van", "3", "Van (radar)", 8],
  ["tank", "4", "Tank", 4],
  ["missile-launcher", "5", "Missile Launcher", 3],
  ["smart-missile", "6", "Smart Missile", 8],
] as const;

export type ChopperMenuAction =
  | "resume"
  | "new-tutorial"
  | "new-armor-alley"
  | "new-net-battle"
  | "quit";

export interface ChopperViewActions {
  onMenuAction(action: ChopperMenuAction): void | Promise<void>;
  onOpenMenu(): void;
  onPause(): void;
  onMute(): void;
  onOrder(unit: string): void;
}

export interface ChopperView {
  root: Window;
  radar: Canvas;
  battlefield: Canvas;
  lobby: LobbyHost;
  setActions(actions: ChopperViewActions): void;
  setFunds(value: number): void;
  setAlert(text: string): void;
  setStatus(values: { hp: number; fuel: number; ammo: string; baseHp: string }): void;
  setMute(muted: boolean): void;
  setPauseVisible(visible: boolean): void;
  setOrderPanelVisible(visible: boolean): void;
  setOrderFunds(funds: number): void;
  showMenu(title: string, resumeVisible: boolean): void;
  hideMenu(): void;
  hideOverlay(): void;
  showSoloResult(won: boolean, restart: () => void): void;
  showCountdown(text: string | null): void;
  showMatchResult(won: boolean, rematch: () => void, exit: () => void): void;
  setRematchState(voted: boolean, text: string): void;
  dispose(): void;
}

const noActions: ChopperViewActions = {
  onMenuAction: () => {},
  onOpenMenu: () => {},
  onPause: () => {},
  onMute: () => {},
  onOrder: () => {},
};

export function buildChopperView(chrome: WindowChrome): ChopperView {
  return mountView(chrome, () => {
    let actions = noActions;
    let lobbyHostAction = () => {};
    let lobbyLeaveAction = () => {};
    let overlayAction: (() => void) | null = null;
    let rematchAction = () => {};
    let exitMatchAction = () => {};

    const newGameButton = new ToolButton()
      .child(new Span("New Game"))
      .child(new Icon("chevron-down").w(14).h(14))
      .onClick(() => actions.onOpenMenu());
    const pauseButton = new ToolButton("Pause").onClick(() => actions.onPause());
    const muteIcon = new Icon("volume-2").w(14).h(14);
    const muteButton = new ToolButton()
      .controlId("chopper-mute")
      .tooltip("Mute (M)")
      .ariaLabel("Mute (M)")
      .child(muteIcon)
      .onClick(() => actions.onMute());
    const funds = new Span("0")
      .controlId("chopper-funds-value")
      .displayFont()
      .size(13)
      .color(rForeground(0.85));
    const alerts = new Span()
      .growAuto()
      .clip()
      .nowrap()
      .mono()
      .size(13)
      .color(rAccent(0.95))
      .textShadow(rAccent(0.4), 0, 0, 4);
    const toolbar = new Toolbar()
      .gap(6)
      .children([newGameButton, pauseButton, muteButton])
      .child(new Box().growAuto())
      .child(
        new Span()
          .controlId("chopper-funds")
          .block()
          .displayFont()
          .size(13)
          .color(rForeground(0.85))
          .letterSpacing(0.06)
          .text("FUNDS ")
          .child(funds),
      )
      .child(alerts);

    const radar = new Canvas().block().wFull().h(28);
    const radarBand = new Box()
      .flexNone()
      .h(28)
      .bg(rForeground(0.06))
      .borderBottom(rForeground(0.18))
      .child(radar);

    const battlefield = new Canvas().absolute().inset().fill().block().keepFocused();
    const orderButtons = new Map<string, Button>();
    const orderList = new Box().flexCol().gap(2);
    for (const [unit, hotkey, label, cost] of ORDER_ROWS) {
      const button = new Button()
        .gridTracks([px(22), fr(1), px(28)])
        .items("center")
        .gap(6)
        .minW(0)
        .padY(4)
        .padX(8)
        .bg(rTransparent())
        .border(rForeground(0.2))
        .color(rForeground(0.95))
        .mono()
        .size(13)
        .align("left")
        .hover((style) => style.bg(rAccent(0.16)))
        .child(new Span(hotkey).color(rAccent(0.9)))
        .child(new Span(label))
        .child(new Span(String(cost)).align("right").color(rForeground(0.7)))
        .onClick(() => actions.onOrder(unit));
      orderButtons.set(unit, button);
      orderList.child(button);
    }
    const orderPanel = new Box()
      .controlId("chopper-order-panel")
      .absolute()
      .top(12)
      .right(12)
      .z(4)
      .w(220)
      .padY(8)
      .padX(10)
      .bg(rBackground(0.88))
      .border(rForeground(0.3))
      .mono()
      .color(rForeground(0.95))
      .hidden()
      .child(
        new Span("ORDER UNITS")
          .block()
          .size(14)
          .letterSpacing(0.18)
          .align("center")
          .padB(4)
          .mB(6)
          .borderBottom(rForeground(0.18)),
      )
      .child(orderList)
      .child(
        new Span("Tab to close").block().mT(6).size(11).align("center").color(rForeground(0.45)),
      );

    const menuTitle = new Span()
      .size(22)
      .letterSpacing(0.06)
      .align("center")
      .mB(6)
      .color(rAccent(0.95));
    const menuButton = (action: ChopperMenuAction, label: string) =>
      new Button(label)
        .minW(0)
        .padY(6)
        .padX(10)
        .bg(rTransparent())
        .border(rForeground(0.25))
        .color(rForeground(0.95))
        .mono()
        .size(14)
        .align("left")
        .hover((style) => style.bg(rAccent(0.15)))
        .onClick(() => actions.onMenuAction(action));
    const resumeButton = menuButton("resume", "Resume");
    const menuCard = new Box()
      .flexCol()
      .gap(6)
      .padY(16)
      .padX(20)
      .minW(260)
      .bg(rBackground(0.95))
      .border(rForeground(0.3))
      .children([
        menuTitle,
        resumeButton,
        menuButton("new-tutorial", "New Game — Tutorial"),
        menuButton("new-armor-alley", "New Game — Armor Alley"),
        menuButton("new-net-battle", "New Game — Net Battle"),
        menuButton("quit", "Close Window"),
      ]);
    const menu = new Box()
      .absolute()
      .inset()
      .z(6)
      .flexRow()
      .items("center")
      .justify("center")
      .bg(rBackground(0.7))
      .mono()
      .child(menuCard);

    const peers = new Box().h(120).scrollY().border(rForeground(0.15)).semantics({ role: "list" });
    const matches = new Box()
      .h(120)
      .scrollY()
      .border(rForeground(0.15))
      .semantics({ role: "list" });
    const lobbyStatus = new Span().size(12).align("center").color(rForeground(0.6));
    const lobbyAction = (label: string, run: () => void) =>
      new Button(label)
        .minW(0)
        .padY(6)
        .padX(10)
        .bg(rTransparent())
        .border(rForeground(0.25))
        .color(rForeground(0.95))
        .mono()
        .size(14)
        .hover((style) => style.bg(rAccent(0.15)))
        .onClick(run);
    const lobbyCard = new Box()
      .flexCol()
      .gap(10)
      .padY(16)
      .padX(20)
      .minW(420)
      .bg(rBackground(0.95))
      .border(rForeground(0.3))
      .child(
        new Span("NET BATTLE LOBBY")
          .size(22)
          .letterSpacing(0.06)
          .align("center")
          .color(rAccent(0.95)),
      )
      .child(
        new Box()
          .gridCols(2)
          .gap(12)
          .child(
            new Box()
              .child(
                new Span("PLAYERS ONLINE")
                  .block()
                  .mB(4)
                  .size(11)
                  .letterSpacing(0.18)
                  .color(rForeground(0.6)),
              )
              .child(peers),
          )
          .child(
            new Box()
              .child(
                new Span("OPEN MATCHES")
                  .block()
                  .mB(4)
                  .size(11)
                  .letterSpacing(0.18)
                  .color(rForeground(0.6)),
              )
              .child(matches),
          ),
      )
      .child(
        new Box()
          .flexRow()
          .gap(6)
          .justify("center")
          .child(lobbyAction("Host a match", () => lobbyHostAction()))
          .child(lobbyAction("Back to menu", () => lobbyLeaveAction())),
      )
      .child(lobbyStatus);
    const lobby = new Box()
      .absolute()
      .inset()
      .z(7)
      .flexRow()
      .items("center")
      .justify("center")
      .bg(rBackground(0.85))
      .mono()
      .hidden()
      .child(lobbyCard);

    const soloTitle = new Span().size(56).letterSpacing(0.06);
    const solo = new Box()
      .flexCol()
      .items("center")
      .gap(12)
      .hidden()
      .child(soloTitle)
      .child(new Span("Click to play again").size(18).color(rForeground(0.7)));
    const countdown = new Span().size(120).letterSpacing(0.04).lineHeight(1).hidden();
    const matchTitle = new Span().size(56).letterSpacing(0.06);
    const rematchButton = resultButton("REMATCH").onClick(() => rematchAction());
    const exitButton = resultButton("EXIT").onClick(() => exitMatchAction());
    const vote = new Span().size(16).color(rForeground(0.7)).mT(4).minH(20);
    const matchResult = new Box()
      .flexCol()
      .items("center")
      .gap(12)
      .hidden()
      .child(matchTitle)
      .child(new Box().flexRow().gap(12).mT(8).children([rematchButton, exitButton]))
      .child(vote);
    const overlay = new Box()
      .absolute()
      .inset()
      .z(5)
      .flexCol()
      .items("center")
      .justify("center")
      .gap(12)
      .bg(rBackground(0.65))
      .backdropBlur(2)
      .mono()
      .color(rForeground(0.95))
      .cursor("pointer")
      .hidden()
      .children([solo, countdown, matchResult])
      .onClick(() => overlayAction?.());

    const stage = new Box()
      .relative()
      .grow()
      .minH(0)
      .clip()
      .linearGradient(180, [
        { color: rAccent(0.08), position: 0 },
        { color: rForeground(0.04), position: 0.7 },
        { color: rForeground(0.18), position: 1 },
      ])
      .children([battlefield, orderPanel, overlay, menu, lobby]);

    const hpFill = meterFill();
    const fuelFill = meterFill();
    const ammo = valueStat("AMMO", "64 / 4 / 2");
    const base = valueStat("BASE", "1000");
    const statusbar = new StatusBar()
      .gap(12)
      .selectable()
      .children([
        barStat("HP", hpFill),
        barStat("FUEL", fuelFill),
        ammo.root,
        new Box().growAuto(),
        base.root,
      ]);

    const root = new Window(chrome)
      .fill()
      .minW(640)
      .minH(400)
      .bg(rWindow())
      .color(rForeground())
      .children([toolbar, radarBand, stage, statusbar]);

    let peerRows: Box[] = [];
    let matchRows: Box[] = [];
    const lobbyApi: LobbyHost = {
      setVisible(visible) {
        lobby.hidden(!visible);
      },
      setStatus(text) {
        lobbyStatus.text(text);
      },
      setPeers(rows) {
        for (const row of peerRows) row.dispose();
        peerRows = rows.map(({ name, tag }) => listRow(name, tag));
        peers.replaceChildren(peerRows);
      },
      setMatches(rows, onJoin) {
        for (const row of matchRows) row.dispose();
        matchRows = rows.map(({ matchId, label }) =>
          listRow(
            label,
            new Button("Join")
              .minW(0)
              .padY(2)
              .padX(6)
              .bg(rTransparent())
              .border(rAccent(0.5))
              .color(rAccent(0.95))
              .mono()
              .size(12)
              .onClick(() => onJoin(matchId)),
          ),
        );
        matches.replaceChildren(matchRows);
      },
      onHost(handler) {
        lobbyHostAction = handler;
      },
      onLeave(handler) {
        lobbyLeaveAction = handler;
      },
    };

    return {
      root,
      radar,
      battlefield,
      lobby: lobbyApi,
      setActions(next) {
        actions = next;
      },
      setFunds(value) {
        funds.text(String(value));
      },
      setAlert(text) {
        alerts.text(text);
      },
      setStatus(values) {
        hpFill.w(percent(Math.max(0, values.hp / 25) * 100));
        fuelFill.w(percent(Math.max(0, values.fuel) * 100));
        ammo.value.text(values.ammo);
        base.value.text(values.baseHp);
      },
      setMute(muted) {
        muteIcon.name(muted ? "volume-x" : "volume-2");
      },
      setPauseVisible(visible) {
        pauseButton.hidden(!visible);
      },
      setOrderPanelVisible(visible) {
        orderPanel.hidden(!visible);
      },
      setOrderFunds(value) {
        for (const [unit, , , cost] of ORDER_ROWS) orderButtons.get(unit)?.disabled(value < cost);
      },
      showMenu(title, resumeVisible) {
        menuTitle.text(title);
        resumeButton.hidden(!resumeVisible);
        menu.hidden(false);
      },
      hideMenu() {
        menu.hidden();
      },
      hideOverlay() {
        overlayAction = null;
        overlay.hidden().pointerEvents("auto").cursor("pointer");
        solo.hidden();
        countdown.hidden();
        matchResult.hidden();
      },
      showSoloResult(won, restart) {
        overlayAction = restart;
        soloTitle.text(won ? "VICTORY" : "DEFEAT");
        solo.hidden(false);
        countdown.hidden();
        matchResult.hidden();
        overlay.pointerEvents("auto").cursor("pointer").hidden(false);
      },
      showCountdown(text) {
        overlayAction = null;
        if (text === null) {
          overlay.hidden().pointerEvents("auto").cursor("pointer");
          countdown.hidden();
          return;
        }
        countdown.text(text).hidden(false);
        solo.hidden();
        matchResult.hidden();
        overlay.pointerEvents("none").cursor("default").hidden(false);
      },
      showMatchResult(won, rematch, exit) {
        overlayAction = null;
        rematchAction = rematch;
        exitMatchAction = exit;
        matchTitle.text(won ? "VICTORY" : "DEFEAT");
        rematchButton.disabled(false).border(rForeground(0.4)).color(rForeground(0.95));
        vote.text("");
        solo.hidden();
        countdown.hidden();
        matchResult.hidden(false);
        overlay.pointerEvents("auto").cursor("pointer").hidden(false);
      },
      setRematchState(voted, text) {
        rematchButton
          .disabled(voted)
          .border(rForeground(voted ? 0.85 : 0.4))
          .color(rForeground(voted ? 0.6 : 0.95));
        vote.text(text);
      },
    };
  });
}

function resultButton(label: string): Button {
  return new Button(label)
    .minW(0)
    .padY(6)
    .padX(18)
    .bg(rBackground(0.7))
    .border(rForeground(0.4))
    .color(rForeground(0.95))
    .mono()
    .size(22)
    .letterSpacing(0.1)
    .hover((style) => style.bg(rForeground(0.15)));
}

function meterFill(): Box {
  return new Box().block().hFull().wFull().bg(rForeground(0.85)).motion(["width"], 120, "linear");
}

function statRoot(label: string): Span {
  return new Span()
    .inlineFlex()
    .items("center")
    .gap(6)
    .mono()
    .size(12)
    .color(rForeground(0.7))
    .letterSpacing(0.1)
    .child(new Span(label).size(10).letterSpacing(0.18));
}

function barStat(label: string, fill: Box): Span {
  return statRoot(label).child(
    new Span()
      .inlineBlock()
      .relative()
      .w(80)
      .h(8)
      .bg(rForeground(0.12))
      .border(rForeground(0.3))
      .child(fill),
  );
}

function valueStat(label: string, initial: string): { root: Span; value: Span } {
  const value = new Span(initial).displayFont().size(13).color(rForeground(0.95));
  return { root: statRoot(label).child(value), value };
}

function listRow(label: string, trailing: string | Button): Box {
  return new Box()
    .flexRow()
    .justify("between")
    .gap(6)
    .padY(4)
    .padX(6)
    .size(13)
    .borderBottom(rForeground(0.08))
    .child(new Span(label))
    .child(typeof trailing === "string" ? new Span(trailing) : trailing);
}
