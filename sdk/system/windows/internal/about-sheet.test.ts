import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { APPS, type AppCredit } from "../../apps.ts";
import { aboutInfoFor, buildAboutBody, loadCreditLicenseText } from "./about-sheet.ts";

function collectTexts(node: WidgetNode, out: string[] = []): string[] {
  const snapshot = widgetKernel(node).snapshot();
  const content = snapshot.state.content;
  if (typeof content.text === "string" && content.text) out.push(content.text);
  for (const child of node.childNodes) collectTexts(child, out);
  return out;
}

function findButtons(node: WidgetNode, out: WidgetNode[] = []): WidgetNode[] {
  if (node.kind === "button") out.push(node);
  for (const child of node.childNodes) findButtons(child, out);
  return out;
}

test("aboutInfoFor resolves manifest metadata and falls back cleanly", () => {
  const prev = APPS["probe-about"];
  APPS["probe-about"] = {
    label: "Probe App",
    kind: "app",
    icon: "px-star",
    description: "A test app.",
    credits: [
      {
        name: "ExampleLib",
        version: "1.2.3",
        license: "MIT",
        copyright: "Copyright (c) Example",
        licenseText: "MIT License text",
      },
    ],
    module: () => Promise.resolve({}),
  };
  const host = recordingEnvironment();
  try {
    const win = new Window({ frame: { name: "Document.txt" } });
    host.environment.mount(win);
    windowSystem(win).configure({ app: "probe-about" });
    const info = aboutInfoFor(win);
    expect(info.label).toBe("Probe App");
    expect(info.icon).toBe("px-star");
    expect(info.description).toBe("A test app.");
    expect(info.subtitle).toBe("Yore · © 2026 Eric Butler");
    expect(info.credits).toHaveLength(1);
    expect(info.credits[0]?.name).toBe("ExampleLib");

    const unknown = new Window({ frame: { name: "Loose Window" } });
    host.environment.mount(unknown);
    windowSystem(unknown).configure({ app: "not-registered" });
    const fallback = aboutInfoFor(unknown);
    expect(fallback.label).toBe("Loose Window");
    expect(fallback.icon).toBe("px-window");
    expect(fallback.credits).toEqual([]);
  } finally {
    host.environment.dispose();
    if (prev) APPS["probe-about"] = prev;
    else delete APPS["probe-about"];
  }
});

test("loadCreditLicenseText reads single, multiple, inline and missing license files", async () => {
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = {
    "vendor/a/LICENSE": encoder.encode("MIT License\nCopyright A"),
    "vendor/b/NOTICE": encoder.encode("Notice for B"),
  };
  const readAsset = (path: string) =>
    path in files
      ? Promise.resolve(files[path] as Uint8Array)
      : Promise.reject(new Error("not found"));

  const single: AppCredit = {
    name: "A",
    license: "MIT",
    licenseFiles: ["vendor/a/LICENSE"],
  };
  expect(await loadCreditLicenseText(single, readAsset)).toBe("MIT License\nCopyright A");

  const multi: AppCredit = {
    name: "AB",
    license: "Apache-2.0",
    licenseFiles: ["vendor/a/LICENSE", "vendor/b/NOTICE"],
  };
  const multiText = await loadCreditLicenseText(multi, readAsset);
  expect(multiText).toContain("── LICENSE (vendor/a/LICENSE) ──");
  expect(multiText).toContain("── NOTICE (vendor/b/NOTICE) ──");
  expect(multiText).toContain("Notice for B");

  const missing: AppCredit = {
    name: "Missing",
    license: "GPL-2.0",
    licenseFiles: ["vendor/missing/LICENSE"],
  };
  expect(await loadCreditLicenseText(missing, readAsset)).toContain(
    "License file unavailable: vendor/missing/LICENSE",
  );
});

test("buildAboutBody renders compact header without credits and credit cards with expandable license", async () => {
  const host = recordingEnvironment();
  host.environment.services.assets.read = (path) =>
    Promise.resolve(new TextEncoder().encode(`Verbatim text from ${path}`));
  try {
    const plain = buildAboutBody(
      {
        appId: "calc",
        label: "Calc",
        icon: "px-calculator",
        description: "A four-function calculator.",
        subtitle: "Wrench App · Yore",
        credits: [],
      },
      host.environment,
    );
    const plainTexts = collectTexts(plain.body);
    expect(plainTexts).toContain("Calc");
    expect(plainTexts).toContain("A four-function calculator.");
    expect(plainTexts).not.toContain("Open-Source Software");
    plain.dispose();

    const withCredits = buildAboutBody(
      {
        appId: "doom",
        label: "DOOM",
        icon: "px-gun",
        description: "DOOM (chocolate-doom WASM port).",
        subtitle: "Yore · © 2026 Eric Butler",
        credits: [
          {
            name: "Chocolate Doom",
            version: "3.0",
            description: "DOOM engine compiled to WebAssembly.",
            license: "GPL-2.0-or-later",
            copyright: "Copyright (C) id Software & Simon Howard",
            url: "https://github.com/chocolate-doom/chocolate-doom",
            sourceUrl: "https://github.com/cloudflare/doom-wasm",
            note: "Distributed under GPL-2.0 with no warranty.",
            licenseFiles: ["vendor/dosbox/LICENSE"],
          },
        ],
      },
      host.environment,
    );
    const texts = collectTexts(withCredits.body);
    expect(texts).toContain("DOOM");
    expect(texts).toContain("Open-Source Software");
    expect(texts).toContain("1 component");
    expect(texts).toContain("Chocolate Doom");
    expect(texts).toContain("GPL-2.0-or-later");
    expect(texts).toContain("Copyright (C) id Software & Simon Howard");

    // Clicking "View License" lazily loads and displays the verbatim license file.
    const buttons = findButtons(withCredits.body);
    expect(buttons).toHaveLength(1);
    const toggle = buttons[0];
    host.environment.mount(withCredits.body);
    const tree = host.renderer.mounts[0];
    host.renderer.emit(
      {
        type: "press",
        id: toggle.id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      tree,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterTexts = collectTexts(withCredits.body);
    expect(afterTexts).toContain("Hide License");
    expect(afterTexts).toContain("Verbatim text from vendor/dosbox/LICENSE");
    withCredits.dispose();
  } finally {
    host.environment.dispose();
  }
});
