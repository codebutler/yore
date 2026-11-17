import { z } from "zod";
import { required } from "../../sdk/std/testing/required.ts";
// The native desktop's accessibility tree, as VoiceOver hears it: a running
// native desktop with Page open is read through the NSAccessibility protocol
// AppKit's AX server answers clients with (ax-inprocess.test.mm, loaded into
// this process), from the window down. Proves the bridge exposes the retained
// tree's semantics — windows, roles, names, values, focus — and that AXPress
// and AXFocused reach the shared renderer.
//
// An out-of-process AX client is what VoiceOver is; in the environment this
// was written in, every system-wide AX call failed (kAXErrorCannotComplete,
// even against Finder), so a VoiceOver pass on real hardware is for a person.
// Needs the GPU journey's variables (page-journey.ts).
import { expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

interface AxNode {
  role: string;
  subrole?: string;
  roleDescription?: string;
  name: string;
  value?: string | number;
  focused?: boolean;
  disabled?: boolean;
  frame?: [number, number, number, number];
  children?: AxNode[];
  selectedRange?: [number, number];
}

const axNodeSchema: z.ZodType<AxNode> = z.lazy(() =>
  z.looseObject({
    role: z.string(),
    subrole: z.string().optional(),
    roleDescription: z.string().optional(),
    name: z.string(),
    value: z.union([z.string(), z.number()]).optional(),
    focused: z.boolean().optional(),
    disabled: z.boolean().optional(),
    frame: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    selectedRange: z.tuple([z.number(), z.number()]).optional(),
    children: z.array(axNodeSchema).optional(),
  }),
);
const flatten = (node: AxNode): AxNode[] => [node, ...(node.children ?? []).flatMap(flatten)];

gpu(
  "VoiceOver reads the native desktop's windows and controls, and presses and focuses them",
  async () => {
    const tools = await mkdtemp(join(tmpdir(), "yore-ax-"));
    const probe = join(tools, "ax-inprocess.dylib");
    const build = Bun.spawnSync([
      "xcrun",
      "clang++",
      "-fobjc-arc",
      "-dynamiclib",
      join(import.meta.dir, "ax-inprocess.test.mm"),
      "-framework",
      "AppKit",
      "-o",
      probe,
    ]);
    expect(build.exitCode).toBe(0);
    const lib = dlopen(probe, {
      ax_dump: { args: ["buffer", "i32"], returns: "i32" },
      ax_focused: { args: ["buffer", "i32"], returns: "i32" },
      ax_act: { args: ["buffer", "i32"], returns: "i32" },
      ax_text: { args: ["i32", "i32", "ptr"], returns: "i32" },
    }).symbols;
    const read = (call: (out: Uint8Array, capacity: number) => number): unknown => {
      let out = new Uint8Array(1 << 20);
      let size = call(out, out.length);
      if (size < 0) size = call((out = new Uint8Array(-size)), out.length);
      return JSON.parse(new TextDecoder().decode(out.subarray(0, size)));
    };
    const ax = async (...args: string[]) => {
      await Bun.sleep(150); // a pump publishes the tree
      if (args[0] === "dump") return JSON.stringify(read(lib.ax_dump));
      if (args[0] === "focused") return JSON.stringify(read(lib.ax_focused));
      const result = lib.ax_act(
        new TextEncoder().encode(`${String(args[1])}\0`),
        args[0] === "press" ? 0 : 1,
      );
      return result === 1 ? "0" : `failed ${String(result)}`;
    };
    const j = await startPageJourney(
      required(library, "scripts/native/accessibility-gpu.test.ts:81"),
      "accessibility-gpu",
    );
    const { settle, until, command } = j;
    try {
      await j.openPage("/Home/Documents/Spoken.page", "<p>Read me aloud.</p>");
      await Bun.sleep(300);
      let tree: AxNode = axNodeSchema.parse(JSON.parse(await ax("dump")));
      if (process.env.YORE_AX_DUMP)
        await Bun.write(process.env.YORE_AX_DUMP, JSON.stringify(tree, null, 1));
      const all = () => flatten(tree);
      // The Page window is a group VoiceOver calls a window, named by its title.
      const page = all().find(
        (node) => node.roleDescription === "window" && node.name === "Spoken.page",
      );
      expect(page).toBeDefined();
      // The whole desktop, not only Page: the taskbar is there too.
      expect(all().some((node) => node.name === "Start menu")).toBe(true);
      const inPage = flatten(required(page, "scripts/native/accessibility-gpu.test.ts:97"));
      // Its toolbar's controls, by role and name.
      for (const name of ["Bold", "Italic", "Underline", "Align Left", "Close"])
        expect(inPage.find((node) => node.role === "AXButton" && node.name === name)).toBeDefined();
      const editor = inPage.find((node) => node.role === "AXTextArea");
      expect(editor).toBeDefined();
      expect(
        required(
          required(editor, "scripts/native/accessibility-gpu.test.ts:103").frame,
          "scripts/native/accessibility-gpu.test.ts:103",
        )[2],
      ).toBeGreaterThan(100);
      // The status bar's counts are text.
      expect(inPage.some((node) => node.role === "AXStaticText" && /words/.test(node.name))).toBe(
        true,
      );

      // AXPress on Bold with the text selected makes it bold, as a click does.
      command({ type: "set-selection", selection: { from: 0, to: 4 } });
      await settle();
      expect(await ax("press", "Bold")).toBe("0");
      await until("Bold to apply", () => j.read("read-html").startsWith("<p><b>Read</b>"));

      // The focused editor is a text area whose value is the document's text;
      // VoiceOver reads and moves its selection, and types into it.
      let focusedEditor = axNodeSchema.parse(JSON.parse(await ax("focused")));
      expect(focusedEditor.role).toBe("AXTextArea");
      expect(focusedEditor.value).toBe("Read me aloud.");
      expect(focusedEditor.selectedRange).toEqual([0, 4]);
      expect(lib.ax_text(5, 2, null)).toBe(1);
      await until("the selection VoiceOver set", () => j.read("read-selected-text") === "me");
      // A screen reader acts on the state it was last told; an action
      // against an older one is refused (text-accessibility.ts).
      await Bun.sleep(250);
      const spoken = new TextEncoder().encode("you\0");
      expect(lib.ax_text(0, 0, ptr(spoken))).toBe(1);
      await until(
        "the text VoiceOver typed",
        () => j.read("read-html") === "<p><b>Read</b> you aloud.</p>",
      );
      await Bun.sleep(250);
      focusedEditor = axNodeSchema.parse(JSON.parse(await ax("focused")));
      expect(focusedEditor.value).toBe("Read you aloud.");

      // AXFocused moves the focus; the focused element is what VoiceOver says.
      expect(await ax("focus", "Italic")).toBe("0");
      await settle();
      await Bun.sleep(250);
      const focused: AxNode = axNodeSchema.parse(JSON.parse(await ax("focused")));
      expect(focused.role).toBe("AXButton");
      expect(focused.name).toBe("Italic");
      tree = axNodeSchema.parse(JSON.parse(await ax("dump")));
      expect(all().find((node) => node.name === "Italic")?.focused).toBe(true);
    } finally {
      await j.dispose();
      await rm(tools, { recursive: true });
    }
  },
  120_000,
);
