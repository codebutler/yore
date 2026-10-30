import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import {
  buildAwayView,
  buildGetinfoView,
  buildInviteView,
  buildJoinChatView,
  buildPrefsView,
} from "./dialogs.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"]): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 80, bottom: 26, width: 80, height: 26 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal", async () => {
  const prefsRenderer = new RecordingRenderer();
  const awayRenderer = new RecordingRenderer();
  const getinfoRenderer = new RecordingRenderer();
  const inviteRenderer = new RecordingRenderer();
  const joinRenderer = new RecordingRenderer();
  const renderers = [prefsRenderer, awayRenderer, getinfoRenderer, inviteRenderer, joinRenderer];
  const calls: string[] = [];
  const prefs = buildPrefsView(recordingWindow(prefsRenderer, "prefs"), {
    read: () => ({
      screenName: "Alyx",
      profile: "Resistance messenger",
      autoConnect: true,
      soundsEnabled: true,
      sendReadReceipts: false,
      shareActivity: true,
      shareMeetings: true,
      awayDuringMeetings: false,
    }),
    onSave: (next) => calls.push(`save:${JSON.stringify(next)}`),
    onClose: () => calls.push("prefs-close"),
  });
  const away = buildAwayView(recordingWindow(awayRenderer, "away"), {
    read: () => "At lunch",
    onConfirm: (message) => calls.push(`away:${message}`),
    onClose: () => calls.push("away-close"),
  });
  const getinfo = buildGetinfoView(recordingWindow(getinfoRenderer, "getinfo"), {
    pubkey: "a".repeat(64),
    screenName: "Alyx",
    status: "available",
    profile: "Resistance messenger",
    iconSvg: Promise.resolve('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    warningLevel: Promise.resolve(42),
  });
  const invite = buildInviteView(recordingWindow(inviteRenderer, "invite"), {
    fromName: "Alyx",
    roomSlug: "retained-lounge",
    password: "secret",
    onAccept: ({ roomSlug, password }) => calls.push(`accept:${roomSlug}:${password}`),
    onClose: () => calls.push("invite-close"),
  });
  const join = buildJoinChatView(recordingWindow(joinRenderer, "join"), {
    onJoin: (slug, password) => calls.push(`join:${slug}:${password}`),
    onClose: () => calls.push("join-close"),
  });

  expect(renderers.map((renderer) => renderer.mounts.length)).toEqual([1, 1, 1, 1, 1]);
  const prefsNodes = descendants(prefs.root);
  const prefsFields = prefsNodes.filter(
    (node) => node.kind === "text-field" || node.kind === "text-area",
  );
  const prefsChecks = prefsNodes.filter((node) => node.kind === "checkbox");
  expect(prefsFields.map((node) => node.state.control.value)).toEqual([
    "Alyx",
    "Resistance messenger",
  ]);
  expect(prefsChecks.map((node) => node.state.control.checked)).toEqual([
    true,
    true,
    false,
    true,
    true,
    false,
  ]);
  prefsRenderer.emit({ type: "input", id: prefsFields[0].id, value: "Gordon" });
  prefsRenderer.emit({ type: "input", id: prefsFields[1].id, value: "Silent professional" });
  prefsChecks[0].activate();
  const prefsSave = prefsNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Save",
  );
  prefsRenderer.emit(press(prefsSave!.id));
  const prefsCancel = prefsNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  prefsRenderer.emit(press(prefsCancel!.id));

  const awayNodes = descendants(away.root);
  const awayArea = awayNodes.find((node) => node.kind === "text-area");
  expect(awayArea?.state.paint.typography).toMatchObject({
    family: "handwriting",
    weight: 700,
    size: 18,
  });
  expect(awayArea?.state.control.value).toBe("At lunch");
  awayRenderer.emit({ type: "input", id: awayArea!.id, value: "Back soon" });
  const awayConfirm = awayNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "I'm Away",
  );
  awayRenderer.emit(press(awayConfirm!.id));
  const awayCancel = awayNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  awayRenderer.emit(press(awayCancel!.id));

  await Promise.resolve();
  const getinfoNodes = descendants(getinfo.root);
  expect(getinfoNodes.find((node) => node.kind === "image")?.state.content.imageSource).toStartWith(
    "data:image/svg+xml;utf8,",
  );
  expect(getinfoNodes.some((node) => node.state.content.text === "42%")).toBe(true);
  expect(getinfoNodes.some((node) => node.state.content.text === "Alyx")).toBe(true);

  const inviteAccept = descendants(invite.root).find(
    (node) => node.kind === "button" && node.state.content.text === "Accept",
  );
  inviteRenderer.emit(press(inviteAccept!.id));

  const joinNodes = descendants(join.root);
  const joinInputs = joinNodes.filter((node) => node.kind === "text-field");
  expect(joinInputs).toHaveLength(2);
  expect(joinInputs[1].state.control.inputType).toBe("password");
  joinRenderer.emit({ type: "input", id: joinInputs[0].id, value: "#Retained Room" });
  joinRenderer.emit({ type: "input", id: joinInputs[1].id, value: "opensesame" });
  const goChat = joinNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Go Chat",
  );
  joinRenderer.emit(press(goChat!.id));

  expect(calls).toEqual([
    'save:{"screenName":"Gordon","profile":"Silent professional","autoConnect":false,"soundsEnabled":true,"sendReadReceipts":false,"shareActivity":true,"shareMeetings":true,"awayDuringMeetings":false}',
    "prefs-close",
    "away:Back soon",
    "away-close",
    "accept:retained-lounge:secret",
    "invite-close",
    "join:retained-room:opensesame",
    "join-close",
  ]);
  expect(joinInputs.map((node) => node.state.control.value)).toEqual(["", ""]);

  for (const view of [prefs, away, getinfo, invite, join]) {
    view.dispose();
    view.dispose();
    // A view is one content generation of its window: dispose empties the window
    // and leaves the frame mounted for the next generation (see mountView).
    expect(view.root.lifecycle).toBe("mounted");
    expect(view.root.childNodes).toHaveLength(0);
  }
  expect(renderers.map((renderer) => renderer.unmounts.length)).toEqual([0, 0, 0, 0, 0]);
});
