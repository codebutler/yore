import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Page on the Skia renderer, in the real SDL/Metal desktop: open a document,
// see it drawn, format it from Page's own toolbar through a real mouse click,
// save, and see a document the native profile cannot draw refused where the
// text would be. Keyboard and pointer editing inside the document are not
// wired natively yet (docs/native-rich-text-editing.md).
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "Page opens, formats and saves on the native Skia renderer, and refuses what it cannot draw",
  async () => {
    const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
    const files = await import("../../sdk/system/files.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-page-gpu-"));
    const storage = createNativeStorage(profile);
    storage.local.set("yore.saver.disabled", "1");
    storage.local.set("yore.welcome.disabled", "1");
    storage.dispose();
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/page-gpu.test.ts:26"),
      profile,
      bootUser: "Page Test",
    });
    const sdl = dlopen(
      parseSdlBuildManifest(
        await readFile(
          join(dirname(required(library, "scripts/native/page-gpu.test.ts:28")), "manifest.json"),
          "utf8",
        ),
      ).sdl.path,
      { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
    );
    const mouse = (type: number, x: number, y: number, held: boolean) => {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, type, true);
      if (type === 0x400) view.setUint32(24, held ? 1 : 0, true);
      else {
        view.setUint8(24, 1);
        view.setUint8(25, type === 0x401 ? 1 : 0);
      }
      view.setFloat32(28, x, true);
      view.setFloat32(32, y, true);
      if (!sdl.symbols.SDL_PushEvent(ptr(event))) throw new Error("SDL_PushEvent failed");
    };
    const trees = () =>
      desktop.renderer.host.inputRoots
        .snapshot()
        .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId));
    const editors = () => trees().flatMap((tree) => [...tree.richTexts.values()]);
    const until = async (what: string, ready: () => boolean, ms = 10_000) => {
      const end = performance.now() + ms;
      while (!ready()) {
        if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await Bun.sleep(10);
      }
    };
    const capture = async (name: string) => {
      await Bun.sleep(1000); // the window's opening effect
      if (shots) await Bun.write(join(shots, `${name}.png`), desktop.renderer.screenshot());
    };
    try {
      await desktop.ready;
      const source =
        "<h1>Page on Skia</h1>" +
        "<p>The same <b>RichTextEditor</b> and shared editing owner, drawn by the " +
        '<i>native</i> renderer in <font color="#b03060">colour</font> and ' +
        '<span style="font-size:20px">sizes</span>.</p>' +
        "<h2>Second heading</h2><p>Last paragraph.</p>";
      await files.write("/Home/Documents/Native.page", {
        type: "page",
        creator: "page",
        body: source,
      });
      await files.write("/Home/Documents/Quoted.page", {
        type: "page",
        creator: "page",
        body: "<p>Before</p><table><tbody><tr><td><table><tbody><tr><td>Nested</td></tr></tbody></table></td></tr></tbody></table>",
      });
      const page = await (await import("../../sdk/system/apps.ts")).loadAppModule("page");
      if (!page.openFile) throw new Error("Page has no openFile handler");
      await page.openFile({ path: "/Home/Documents/Native.page" });
      await until("the document to present", () => {
        const editor = editors().at(0);
        try {
          return !!editor && !editor.refusal && editor.caret() !== null;
        } catch {
          return false; // a reflow is pending
        }
      });
      const editor = required(editors().at(0), "Page editor did not present");
      expect(editor.command({ type: "read-html" })).toEqual({ type: "string", value: source });
      await capture("page-opened");
      // Page focuses its editor once the window shows.
      expect(trees().some((tree) => tree.focus === editor.id)).toBe(true);

      // Format from Page's own toolbar: select a word, click Bold.
      const offsets = editor.command({ type: "read-offset-text" });
      const from = offsets?.type === "string" ? offsets.value.indexOf("Last") : -1;
      expect(from).toBeGreaterThan(0);
      editor.command({ type: "set-selection", selection: { from, to: from + 4 } });
      let bold: { left: number; top: number; width: number; height: number } | null = null;
      for (const tree of trees())
        tree.scene.walk((node) => {
          if (!bold && node.state.content.tooltip?.startsWith("Bold")) bold = tree.rect(node.id);
        });
      const readBold = (): typeof bold => bold;
      expect(readBold()).not.toBeNull();
      const { left, top, width, height } = required(
        readBold(),
        "scripts/native/page-gpu.test.ts:105",
      );
      mouse(0x400, left + width / 2, top + height / 2, false);
      mouse(0x401, left + width / 2, top + height / 2, true);
      mouse(0x402, left + width / 2, top + height / 2, false);
      await until("the toolbar's bold to apply", () => {
        const html = editor.command({ type: "read-html" });
        return html?.type === "string" && html.value !== source;
      });
      const formatted = editor.command({ type: "read-html" });
      expect(formatted?.type === "string" && formatted.value).toContain("<b>Last</b> paragraph.");
      await capture("page-formatted");
      // Page saves the formatted document through its own persistence path.
      const saved = async () => (await files.readBlob("/Home/Documents/Native.page")).text();
      const end = performance.now() + 10_000;
      while ((await saved()) === source && performance.now() < end) await Bun.sleep(50);
      expect(await saved()).not.toBe(source);

      // A table inside a table cell is not drawn natively yet. Opened the way Filer
      // opens it, the refusal is a "Can't open" notice and no window is left
      // behind.
      const { openEntry } = await import("../../sdk/system/files/internal/file-opener.ts");
      await openEntry(await files.stat("/Home/Documents/Quoted.page"));
      let notice = false;
      await until("the refusal notice", () => {
        for (const tree of trees())
          tree.scene.walk((node) => {
            if (JSON.stringify(node.state.content).includes("nested table")) notice = true;
          });
        return notice;
      });
      await capture("page-refused");
      const { appWindows } = await import("../../sdk/system/apps.ts");
      expect(appWindows("page").length).toBe(1);
      expect(await (await files.readBlob("/Home/Documents/Quoted.page")).text()).toBe(
        "<p>Before</p><table><tbody><tr><td><table><tbody><tr><td>Nested</td></tr></tbody></table></td></tr></tbody></table>",
      );
    } finally {
      await desktop.dispose();
      await desktop.closed;
      sdl.close();
      await rm(profile, { recursive: true });
    }
  },
  120_000,
);
