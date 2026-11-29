import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Button, Image, Input, Window } from "../../sdk/gui/toolkit.ts";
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
  root.own(() => {
    mounted.unmount();
  });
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
    onAccept: ({ roomSlug, password }) => calls.push(`accept:${roomSlug}:${String(password)}`),
    onClose: () => calls.push("invite-close"),
  });
  const join = buildJoinChatView(recordingWindow(joinRenderer, "join"), {
    onJoin: (slug, password) => calls.push(`join:${slug}:${String(password)}`),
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
  prefsRenderer.emit(
    press(
      requiredFixtureValue(
        prefsSave,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires prefsSave",
      ).id,
    ),
  );
  const prefsCancel = prefsNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  prefsRenderer.emit(
    press(
      requiredFixtureValue(
        prefsCancel,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires prefsCancel",
      ).id,
    ),
  );

  const awayNodes = descendants(away.root);
  const awayArea = awayNodes.find((node) => node.kind === "text-area");
  expect(awayArea?.state.paint.typography).toMatchObject({
    family: "handwriting",
    weight: 700,
    size: 18,
  });
  expect(awayArea?.state.control.value).toBe("At lunch");
  awayRenderer.emit({
    type: "input",
    id: requiredFixtureValue(
      awayArea,
      "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires awayArea",
    ).id,
    value: "Back soon",
  });
  const awayConfirm = awayNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "I'm Away",
  );
  awayRenderer.emit(
    press(
      requiredFixtureValue(
        awayConfirm,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires awayConfirm",
      ).id,
    ),
  );
  const awayCancel = awayNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  awayRenderer.emit(
    press(
      requiredFixtureValue(
        awayCancel,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires awayCancel",
      ).id,
    ),
  );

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
  inviteRenderer.emit(
    press(
      requiredFixtureValue(
        inviteAccept,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires inviteAccept",
      ).id,
    ),
  );

  const joinNodes = descendants(join.root);
  const joinInputs = joinNodes.filter((node) => node.kind === "text-field");
  expect(joinInputs).toHaveLength(2);
  expect(joinInputs[1].state.control.inputType).toBe("password");
  joinRenderer.emit({ type: "input", id: joinInputs[0].id, value: "#Retained Room" });
  joinRenderer.emit({ type: "input", id: joinInputs[1].id, value: "opensesame" });
  const goChat = joinNodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Go Chat",
  );
  joinRenderer.emit(
    press(
      requiredFixtureValue(
        goChat,
        "Buzz utility dialogs retain controls, callbacks, semantic styling, and disposal requires goChat",
      ).id,
    ),
  );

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

for (const trigger of ["button", "enter"] as const) {
  test(`join ${trigger} retains both callbacks after the first closes its window`, async () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "join-retirement" } });
    const joining = Promise.withResolvers<undefined>();
    const closing = Promise.withResolvers<undefined>();
    const calls: string[] = [];
    const hooks = {
      onJoin(slug: string, password: string | null) {
        expect(this).toBe(hooks);
        expect(password).toBeNull();
        calls.push(slug);
        win.dispose();
        return joining.promise;
      },
      onClose() {
        expect(this).toBe(hooks);
        calls.push("close");
        return closing.promise;
      },
    };
    host.environment.mount(win);
    const view = buildJoinChatView(win, hooks);
    win.setVisibility(true);
    const field = requiredFixtureValue(
      descendants(win)
        .filter((node): node is Input => node instanceof Input)
        .at(0),
      "join room name",
    );
    field.value("cool-room");
    const own = spyOn(host.environment.retirement, "own");
    try {
      if (trigger === "button") {
        const button = requiredFixtureValue(
          descendants(win).find(
            (node): node is Button => node instanceof Button && node.getText() === "Go Chat",
          ),
          "Go Chat button",
        );
        host.renderer.emit(press(button.id));
      } else
        host.renderer.emit({
          type: "key",
          id: field.id,
          kind: "down",
          key: "Enter",
          code: "Enter",
          repeat: false,
          composing: false,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        });
      expect(calls).toEqual(["cool-room", "close"]);
      expect(own).toHaveBeenCalledWith(joining.promise);
      expect(own).toHaveBeenCalledWith(closing.promise);
      let settled = false;
      const retirement = host.environment.retirement.settled();
      const observed = retirement.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      const failure = new Error("join failed");
      joining.reject(failure);
      closing.resolve();
      try {
        await retirement;
        throw new Error("join failure must remain owned");
      } catch (error) {
        expect(error).toBe(failure);
      }
      await observed;
    } finally {
      joining.resolve();
      closing.resolve();
      own.mockRestore();
      view.dispose();
      win.dispose();
    }
  });
}

test("Get Info retires pending metadata and skips late avatar publication", async () => {
  const host = recordingEnvironment();
  const win = new Window({ frame: { name: "info-retirement" } });
  const avatar = Promise.withResolvers<string>();
  const warning = Promise.withResolvers<number>();
  host.environment.mount(win);
  const view = buildGetinfoView(win, {
    pubkey: "peer",
    iconSvg: avatar.promise,
    warningLevel: warning.promise,
  });
  const image = requiredFixtureValue(
    descendants(win).find((node): node is Image => node instanceof Image),
    "Info avatar",
  );
  const source = spyOn(image, "source");
  try {
    win.dispose();
    let settled = false;
    const retirement = host.environment.retirement.settled();
    const observed = retirement.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    const failure = new Error("warning lookup failed");
    avatar.resolve("<svg></svg>");
    warning.reject(failure);
    try {
      await retirement;
      throw new Error("metadata failure must remain owned");
    } catch (error) {
      expect(error).toBe(failure);
    }
    await observed;
    expect(source).not.toHaveBeenCalled();
  } finally {
    avatar.resolve("");
    warning.resolve(0);
    source.mockRestore();
    view.dispose();
    win.dispose();
  }
});
