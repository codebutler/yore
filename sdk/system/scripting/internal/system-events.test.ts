import { afterEach, expect, test } from "bun:test";
import { emit, on } from "../../bus.ts";
import { Window } from "../../../gui/toolkit.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { TOPIC_WINDOW_CLOSED } from "../../windows/internal/window-close-events.ts";
import { _uninstallScriptingBridges, installScriptingBridges } from "./system-events.ts";

afterEach(() => _uninstallScriptingBridges());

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
