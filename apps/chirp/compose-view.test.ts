import { expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window, Button, TextArea } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as dialogs from "../../sdk/system/dialog.ts";
import * as net from "./service/net.ts";
import * as media from "./service/media.ts";
import * as mediaStore from "./service/store.ts";
import * as picker from "./chirp-window.ts";
import { createChirpStore } from "./store.ts";
import { buildComposeView, type ComposeViewOpts } from "./compose-view.ts";

function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function fixture(onDone: () => unknown = () => {}) {
  const host = recordingEnvironment();
  const command = host.renderer.command.bind(host.renderer);
  // The recording field is not focused; autocomplete queries its real
  // optional selection capability before handling an input event.
  host.renderer.command = (tree, request) =>
    request.type === "read-text-selection"
      ? { type: "text-selection", selection: null }
      : command(tree, request);
  const window = new Window({ frame: { name: "chirp-compose" } });
  host.environment.mount(window);
  window.setVisibility(true);
  const store = createChirpStore();
  const options: ComposeViewOpts = { store, request: { kind: "new" }, onDone };
  const view = buildComposeView(window, options);
  const press = (button: Button) =>
    host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  const button = (text: string) =>
    required(
      nodes(window).find(
        (node): node is Button => node instanceof Button && node.getText() === text,
      ),
      text,
    );
  const edit = (text: string) =>
    host.renderer.emit({
      type: "input",
      id: required(
        nodes(window).find((node): node is TextArea => node instanceof TextArea),
        "compose text",
      ).id,
      value: text,
    });
  return {
    host,
    window,
    store,
    options,
    view,
    press,
    button,
    edit,
    dispose() {
      view.dispose();
      window.dispose();
      store.revokeAvatarUrls();
      host.environment.dispose();
    },
  };
}
async function drain() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("Send preserves eager text, onDone receiver and delayed close failure through reentrant disposal", async () => {
  const close = Promise.withResolvers<boolean>();
  const failure = { close: "failed after posting" };
  const post = spyOn(net, "post").mockResolvedValue({
    id: "posted",
    author: "author",
    kind: "note",
    ts: 1,
    text: "text",
  });
  const alert = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const f = fixture();
  f.options.onDone = function () {
    expect(this).toBe(f.options);
    f.window.dispose();
    return close.promise;
  };
  try {
    f.edit("  eager text  ");
    f.press(f.button("Send"));
    expect(post.mock.calls[0]).toEqual(["eager text", undefined]);
    await drain();
    expect(f.window.lifecycle).toBe("disposed");
    let settled = false;
    const retired = f.host.environment.retirement.settled().then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    close.reject(failure);
    expect(await retired).toBe(failure);
    expect(alert).not.toHaveBeenCalled();
  } finally {
    close.resolve(true);
    post.mockRestore();
    alert.mockRestore();
    f.dispose();
  }
});

for (const stage of ["prepare", "persist"] as const)
  test(`retired composer does not allocate attachment URLs after delayed ${stage}`, async () => {
    const prepared = Promise.withResolvers<Awaited<ReturnType<typeof media.prepareMedia>>>();
    const persisted = Promise.withResolvers<undefined>();
    const blob = new Blob(["sound"], { type: "audio/wav" });
    const value = { blob, mime: "audio/wav", hash: "fixture" };
    let onFile: Parameters<typeof picker.openFilePicker>[1] | undefined;
    const filePicker = spyOn(picker, "openFilePicker").mockImplementation((_accept, callback) => {
      onFile = callback;
    });
    const prepare = spyOn(media, "prepareMedia").mockImplementation(() =>
      stage === "prepare" ? prepared.promise : Promise.resolve(value),
    );
    const put = spyOn(mediaStore, "putMedia").mockImplementation(() => persisted.promise);
    const url = spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
    const f = fixture();
    try {
      f.press(f.button("Attach image, video, or audio"));
      required(
        onFile,
        "native file picker callback",
      )(new File([blob], "sound.wav", { type: blob.type }));
      await drain();
      if (stage === "persist") expect(put).toHaveBeenCalledTimes(1);
      f.view.dispose();
      prepared.resolve(value);
      persisted.resolve(undefined);
      await f.host.environment.retirement.settled();
      expect(url).not.toHaveBeenCalled();
      if (stage === "prepare") expect(put).not.toHaveBeenCalled();
    } finally {
      prepared.resolve(value);
      persisted.resolve(undefined);
      filePicker.mockRestore();
      prepare.mockRestore();
      put.mockRestore();
      url.mockRestore();
      f.dispose();
    }
  });

test("retired attachment failure remains with its owner and does not open a stale sheet", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof media.prepareMedia>>>();
  const failure = { media: "preparation failed" };
  let onFile: Parameters<typeof picker.openFilePicker>[1] | undefined;
  const filePicker = spyOn(picker, "openFilePicker").mockImplementation((_accept, callback) => {
    onFile = callback;
  });
  const prepare = spyOn(media, "prepareMedia").mockImplementation(() => pending.promise);
  const alert = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const f = fixture();
  try {
    f.press(f.button("Attach image, video, or audio"));
    required(
      onFile,
      "native file picker callback",
    )(new File(["sound"], "sound.wav", { type: "audio/wav" }));
    f.view.dispose();
    const retired = f.host.environment.retirement.settled().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await retired).toBe(failure);
    expect(alert).not.toHaveBeenCalled();
  } finally {
    pending.resolve({ blob: new Blob(), mime: "audio/wav", hash: "cleanup" });
    filePicker.mockRestore();
    prepare.mockRestore();
    alert.mockRestore();
    f.dispose();
  }
});

test("a posting failure after compose disposal retains its original rejection without a stale sheet", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof net.post>>>();
  const failure = { post: "failed after disposal" };
  const post = spyOn(net, "post").mockImplementation(() => pending.promise);
  const alert = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const f = fixture();
  try {
    f.edit("late post");
    f.press(f.button("Send"));
    f.view.dispose();
    const retired = f.host.environment.retirement.settled().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await retired).toBe(failure);
    expect(alert).not.toHaveBeenCalled();
  } finally {
    pending.resolve({ id: "cleanup", kind: "note", author: "author", ts: 1 });
    post.mockRestore();
    alert.mockRestore();
    f.dispose();
  }
});
