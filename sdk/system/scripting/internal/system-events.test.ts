import { beforeEach as beforeFilesTest, afterEach as afterFilesTest } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
let releaseFiles = () => {};
let fixtureVfs: ReturnType<typeof createNativeVfs>;
let fixtureDirectory: string;
beforeFilesTest(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), "yore-bound-files-test-"));
  fixtureVfs = createNativeVfs({ rootDirectory: fixtureDirectory, catalog: {} });
  await fixtureVfs.init();
  releaseFiles = bindFileSystem({
    ...applicationVfs(fixtureVfs),
    invalidate: fixtureVfs.invalidate,
  });
});
afterFilesTest(async () => {
  _uninstallScriptingBridges();
  releaseFiles();
  await fixtureVfs.dispose();
  await rm(fixtureDirectory, { recursive: true, force: true });
});
import { expect, test } from "bun:test";
import { emit, on } from "../../bus.ts";
import { Window } from "../../../gui/toolkit.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { TOPIC_WINDOW_CLOSED } from "../../windows/internal/window-close-events.ts";
import { _uninstallScriptingBridges, installScriptingBridges } from "./system-events.ts";

test("window.closed sanitizes the captured semantic identity after disposal", () => {
  const received: unknown[] = [];
  const off = on("window.closed", (payload) => received.push(payload));
  installScriptingBridges();

  const { environment } = recordingEnvironment();
  const semanticWindow = new Window({
    frame: { name: "Doc", label: "Report", group: "docs" },
  });
  environment.mount(semanticWindow);
  semanticWindow.configure({ app: "text" });
  semanticWindow.dispose();

  emit(TOPIC_WINDOW_CLOSED, { window: semanticWindow, disposition: "detached" });

  expect(received).toEqual([{ app: "text", label: "Report", group: "docs" }]);
  off();
  environment.dispose();
});

test("window.closed preserves the public null normalization for empty identity fields", () => {
  const received: unknown[] = [];
  const off = on("window.closed", (payload) => received.push(payload));
  installScriptingBridges();

  const { environment } = recordingEnvironment();
  const semanticWindow = new Window({ frame: { name: "", label: "", group: "" } });
  environment.mount(semanticWindow);
  semanticWindow.configure({ app: "" });
  semanticWindow.dispose();

  emit(TOPIC_WINDOW_CLOSED, { window: semanticWindow, disposition: "detached" });

  expect(received).toEqual([{ app: null, label: null, group: null }]);
  off();
  environment.dispose();
});

test("failed bridge acquisition retires earlier subscriptions and permits one clean retry", () => {
  releaseFiles();
  const received: unknown[] = [];
  const off = on("window.closed", (payload) => received.push(payload));
  const { environment } = recordingEnvironment();
  const semanticWindow = new Window({ frame: { name: "Retry", label: "Retry" } });
  environment.mount(semanticWindow);
  semanticWindow.configure({ app: "text" });
  try {
    expect(() => {
      installScriptingBridges();
    }).toThrow("Desktop filesystem is not bound");
    emit(TOPIC_WINDOW_CLOSED, { window: semanticWindow, disposition: "detached" });
    expect(received).toEqual([]);
    releaseFiles = bindFileSystem({
      ...applicationVfs(fixtureVfs),
      invalidate: fixtureVfs.invalidate,
    });
    installScriptingBridges();
    installScriptingBridges();
    emit(TOPIC_WINDOW_CLOSED, { window: semanticWindow, disposition: "detached" });
    expect(received).toEqual([{ app: "text", label: "Retry", group: null }]);
    _uninstallScriptingBridges();
    emit(TOPIC_WINDOW_CLOSED, { window: semanticWindow, disposition: "detached" });
    expect(received).toHaveLength(1);
  } finally {
    off();
    environment.dispose();
  }
});
