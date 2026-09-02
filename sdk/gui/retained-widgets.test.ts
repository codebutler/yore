import { expect, test } from "bun:test";
import { computed, onCleanup, signal } from "./reactive.ts";
import { RecordingRenderer, type RetainedNode } from "./retained.ts";
import type { PdfViewerSurface } from "../platform/renderer/pdf-viewer-contract.ts";
import {
  bindKeyed,
  bindRetained,
  Article,
  Badge,
  Box,
  Button,
  Canvas,
  CameraSource,
  FlashConsole,
  PdfPages,
  PdfThumbnails,
  Wasm4Console,
  TerminalSurface,
  Checkbox,
  CodeBlock,
  ContentFrame,
  DataTable,
  Dot,
  EmptyState,
  FieldLabel,
  Fieldset,
  FormRow,
  GhostButton,
  Grid,
  RGlyph,
  Heading,
  Image,
  AudioPlayer,
  VideoPlayer,
  Bold,
  WebView,
  HtmlDocument,
  RHtmlView,
  Icon,
  IconGrid,
  RIconButton,
  RImg,
  InlineCode,
  Input,
  Label,
  LabeledToolButton,
  NavGroup,
  List,
  ListDetail,
  ListRow,
  Legend,
  Notice,
  Panel,
  Para,
  Progress,
  Radio,
  RBox,
  RLink,
  RListbox,
  RMenuButton,
  RSelectList,
  RViewToggle,
  Separator,
  Select,
  SearchField,
  SectionHeader,
  Segmented,
  ShareStatus,
  Sidebar,
  Slider,
  Stack,
  Span,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  TabbedPane,
  SelectionModel,
  Spacer,
  SplitView,
  StatTile,
  StatusToggle,
  TextArea,
  Throbber,
  Toolbar,
  ToolButton,
  Tree,
  VirtualList,
  Window,
  accent,
  autoLength,
  ch,
  background,
  bgButton,
  bgInput,
  bgWindow,
  em,
  fg,
  fr,
  percent,
  px,
  rHex,
  viewportHeight,
  rgb,
  transparent,
  treeBranchIds,
} from "./retained-widgets.ts";
import { mountView } from "./view.ts";
import type { WindowChrome } from "./window-chrome.ts";

test("existing semantic fluent trees construct as retained state", () => {
  const renderer = new RecordingRenderer();
  let saved = false;
  const tree = new Box()
    .flexCol()
    .gap(8)
    .children([
      new Label().text("Hello"),
      new Button().text("Save").onPress(() => void (saved = true)),
    ]);

  expect(renderer.mounts).toHaveLength(0);
  tree.mount(renderer, "compatibility-test");
  expect(renderer.mounts[0].root).toMatchObject({
    kind: "box",
    state: { layout: { mode: "column", gap: 8 } },
    children: [
      { kind: "label", state: { content: { text: "Hello" } } },
      { kind: "button", state: { content: { text: "Save" } } },
    ],
  });
  expect(saved).toBe(false);
});

test("widgets expose closed viewport visibility and layout containment", () => {
  const renderer = new RecordingRenderer();
  const events: string[] = [];
  const viewport = new RBox().scroll();
  const tile = new RBox()
    .contentVisibility(32, 32)
    .containLayout()
    .observeVisibility(
      viewport,
      200,
      () => events.push("show"),
      () => events.push("hide"),
    );
  viewport.child(tile).mount(renderer, "visibility-test");

  expect(tile.state.layout).toMatchObject({
    contentVisibility: "auto",
    intrinsicWidth: 32,
    intrinsicHeight: 32,
    containLayout: true,
  });
  expect(tile.state.interactions.visibility).toEqual({ root: viewport.id, marginPx: 200 });

  renderer.emit({ type: "visibility", id: tile.id, visible: true });
  renderer.emit({ type: "visibility", id: tile.id, visible: false });
  expect(events).toEqual(["show", "hide"]);
});

test("semantic bold text remains an inline retained text run", () => {
  expect(new Bold("Important").snapshot()).toMatchObject({
    kind: "text-run",
    state: {
      content: { text: "Important" },
      paint: { typography: { weight: "bold" } },
    },
  });
});

test("semantic paragraphs retain flowing paragraph identity", () => {
  expect(new Para("Flowing text").m(0).snapshot()).toMatchObject({
    kind: "paragraph",
    state: {
      content: { text: "Flowing text" },
      layout: { margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    },
  });
});

test("mountView mounts and disposes one retained application root", () => {
  const renderer = new RecordingRenderer();
  const visible = signal(true);
  const chrome: WindowChrome = {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "window-chrome");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible,
  };
  const view = mountView(chrome, (cx) => ({
    root: new Window(cx.chrome).children([new Label("Mounted")]),
  }));

  expect(renderer.mounts).toHaveLength(1);
  expect(view.root.lifecycle).toBe("mounted");
  view.dispose();
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});

test("a retained view root owns its reactive scope when its host closes", () => {
  const renderer = new RecordingRenderer();
  const visible = signal(true);
  let cleaned = 0;
  const chrome: WindowChrome = {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "window-host-close");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible,
  };
  const view = mountView(chrome, (cx) => {
    onCleanup(() => cleaned++);
    return { root: new Window(cx.chrome).child(new Label("Mounted")) };
  });

  view.root.dispose();
  expect(cleaned).toBe(1);
  view.dispose();
  expect(cleaned).toBe(1);
});

test("view keymaps yield unmodified navigation keys to focused retained controls", () => {
  const renderer = new RecordingRenderer();
  const visible = signal(true);
  let keyHandler: Parameters<WindowChrome["onKey"]>[0] = () => false;
  let next = 0;
  let find = 0;
  const chrome: WindowChrome = {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "window-keymap");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey(handler) {
      keyHandler = handler;
    },
    activate() {},
    visible,
  };
  const view = mountView(chrome, (cx) => {
    cx.action("next", () => next++);
    cx.action("find", () => find++);
    cx.bindKeys({ arrowright: "next", "mod+f": "find" });
    return { root: new Window(cx.chrome) };
  });
  const key = {
    key: "ArrowRight",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    inText: false,
  };

  expect(keyHandler(key)).toBe(true);
  expect(keyHandler({ ...key, inLocalControl: true })).toBe(false);
  expect(next).toBe(1);
  expect(keyHandler({ ...key, key: "f", meta: true, inLocalControl: true })).toBe(true);
  expect(find).toBe(1);
  view.dispose();
});

test("typed layout and content primitives produce closed semantic state", () => {
  const overlay = new Label("Overlay");
  const tree = new Box().children([
    new Grid(3)
      .gap(6)
      .w(percent(50))
      .children([new Heading(2, "Library"), new Image("/icon.png", "Library icon")]),
    new Stack().h(40).children([overlay]),
    new Separator(),
    new Label("Framed")
      .border(fg(0.4))
      .shadow(fg(0.2), 1, 2, 4)
      .translate(3, 4)
      .scale(1.1)
      .motion(["transform", "opacity"], 120, "ease-out", 10),
  ]);
  const snapshot = tree.snapshot();

  expect(snapshot.children[0]).toMatchObject({
    kind: "grid",
    state: {
      layout: { mode: "grid", columns: 3, gap: 6, width: { unit: "percent", value: 50 } },
    },
    children: [
      {
        kind: "heading",
        state: { content: { text: "Library", headingLevel: 2 }, semantics: { role: "heading" } },
      },
      {
        kind: "image",
        state: { content: { imageSource: "/icon.png", imageAlt: "Library icon" } },
      },
    ],
  });
  expect(snapshot.children[1]).toMatchObject({
    kind: "stack",
    state: { layout: { mode: "stack" } },
  });
  expect(overlay.state.layout).toMatchObject({
    position: "absolute",
    inset: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  expect(snapshot.children[2]).toMatchObject({
    kind: "separator",
    state: { semantics: { role: "separator" } },
  });
  expect(snapshot.children[3].state.paint).toMatchObject({
    border: { width: 1, pattern: "solid" },
    shadow: { offsetX: 1, offsetY: 2, blur: 4, spread: 0 },
    transform: { translateX: 3, translateY: 4, scaleX: 1.1, scaleY: 1.1 },
    motion: {
      properties: ["transform", "opacity"],
      durationMs: 120,
      easing: "ease-out",
      delayMs: 10,
    },
  });
  expect(new Label("Block label").kind).toBe("label");
  expect(new Span("Inline text").kind).toBe("text-run");
  const adaptive = new Grid().gridAutoColumns(88).alignContent("start");
  expect(adaptive.state.layout).toMatchObject({
    mode: "grid",
    autoColumnsMin: 88,
    contentAlign: "start",
  });
  expect(adaptive.state.layout.columns).toBeUndefined();
  adaptive.cols(3);
  expect(adaptive.state.layout).toMatchObject({ mode: "grid", columns: 3 });
  expect(adaptive.state.layout.autoColumnsMin).toBeUndefined();
  const tracked = new Grid().gridTracks([autoLength(), fr(1)]);
  expect(tracked.state.layout).toMatchObject({
    mode: "grid",
    columnTracks: [{ unit: "auto" }, { unit: "fraction", value: 1 }],
  });
  tracked.cols(2);
  expect(tracked.state.layout.columnTracks).toBeUndefined();
});

test("reactive grid tracks and edge borders stay typed", () => {
  const compact = signal(false);
  const grid = new Box()
    .growAuto()
    .hFull()
    .gridRows([autoLength(), fr(1)])
    .bindGridTracks(computed(() => (compact.get() ? [px(0), fr(1)] : [px(240), fr(1)])))
    .bindBorderRight(computed(() => (compact.get() ? null : fg(0.15))))
    .child(new Label("Row").lineHeight(px(17)));

  expect(grid.snapshot()).toMatchObject({
    state: {
      layout: {
        mode: "grid",
        grow: 1,
        shrink: 1,
        basis: { unit: "auto" },
        height: { unit: "fill" },
        columnTracks: [
          { unit: "px", value: 240 },
          { unit: "fraction", value: 1 },
        ],
        rowTracks: [{ unit: "auto" }, { unit: "fraction", value: 1 }],
      },
      paint: { borderRight: { color: fg(0.15), width: 1, pattern: "solid" } },
    },
    children: [{ state: { paint: { typography: { lineHeight: { unit: "px", value: 17 } } } } }],
  });

  compact.set(true);
  expect(grid.snapshot().state.layout.columnTracks).toEqual([px(0), fr(1)]);
  expect(grid.snapshot().state.paint.borderRight).toBeUndefined();
  grid.dispose();
});

test("preformatted code blocks retain semantic content and typography", () => {
  const block = new CodeBlock("first\nsecond").m(0).p(8).mono().preWrap().selectable();
  expect(block.snapshot()).toMatchObject({
    kind: "code-block",
    state: {
      layout: {
        margin: { top: 0, right: 0, bottom: 0, left: 0 },
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
      paint: {
        typography: { family: "mono", preWrap: true },
        userSelect: "text",
      },
      content: { text: "first\nsecond" },
    },
  });
  expect(new CodeBlock("ui by default").snapshot().state.paint.typography?.family).toBe("ui");
  expect(
    new CodeBlock("classic grid").classicMono().snapshot().state.paint.typography?.family,
  ).toBe("classic-mono");
  expect(new Box().font("'VT323', monospace").snapshot().state.paint.typography?.family).toBe(
    "mono",
  );
  expect(
    new Box().font("'Geist Mono', 'VT323', monospace").snapshot().state.paint.typography?.family,
  ).toBe("code");
  const inline = new InlineCode("/Home").chip();
  expect(inline.snapshot()).toMatchObject({
    kind: "text-run",
    state: {
      content: { text: "/Home" },
      layout: { mode: "row", inline: true },
      paint: { typography: { family: "mono" } },
    },
  });

  expect(new Label("fixed width").maxW(ch(16)).pre().snapshot()).toMatchObject({
    state: {
      layout: { maxWidth: { unit: "character", value: 16 } },
      paint: { typography: { pre: true } },
    },
  });
});

test("article and compatibility frame retain semantic native intent", () => {
  const article = new Article().child(new Label("Reader content"));
  const frame = new ContentFrame()
    .sandbox("allow-same-origin allow-forms")
    .referrerPolicy("no-referrer")
    .src("yore://home/")
    .srcdoc("<p>Preview</p>");

  expect(article.snapshot()).toMatchObject({
    kind: "article",
    children: [{ kind: "label", state: { content: { text: "Reader content" } } }],
  });
  expect(frame.snapshot()).toMatchObject({
    kind: "web-view",
    state: {
      content: {
        webDocument: "<p>Preview</p>",
        webSandbox: "allow-same-origin allow-forms",
        webReferrerPolicy: "no-referrer",
      },
    },
  });
  expect(frame.state.content.webSource).toBeUndefined();
});

test("media players and web views retain capability state without native handles", () => {
  const audioUrl = signal<string | null>("blob:audio");
  const frameUrl = signal<string | null>("blob:document");
  const audio = new AudioPlayer().bindSource(audioUrl);
  const video = new VideoPlayer().source("blob:video");
  const frame = new WebView().bindSource(frameUrl).sandbox("allow-same-origin").noBorder();

  expect(audio.snapshot()).toMatchObject({
    kind: "media-player",
    state: {
      content: { mediaType: "audio", mediaSource: "blob:audio", mediaControls: true },
    },
  });
  expect(video.snapshot()).toMatchObject({
    kind: "media-player",
    state: {
      layout: { width: { unit: "fill" }, height: { unit: "fill" } },
      content: {
        mediaType: "video",
        mediaSource: "blob:video",
        mediaControls: true,
        mediaFit: "contain",
        mediaPixelated: true,
      },
    },
  });
  expect(frame.snapshot()).toMatchObject({
    kind: "web-view",
    state: {
      content: { webSource: "blob:document", webSandbox: "allow-same-origin" },
      paint: { border: { width: 0 } },
    },
  });

  audioUrl.set(null);
  frame.document("<p>Preview</p>");
  expect(audio.state.content.mediaSource).toBeUndefined();
  expect(frame.state.content).toMatchObject({ webDocument: "<p>Preview</p>" });
  expect(frame.state.content.webSource).toBeUndefined();
});

test("camera source keeps acquisition and native frames behind renderer commands", async () => {
  const renderer = new RecordingRenderer();
  const camera = new CameraSource();

  expect(camera.snapshot()).toMatchObject({
    kind: "media-player",
    state: {
      content: { mediaType: "video", mediaControls: false, cameraSource: true },
      paint: { opacity: 0, pointerEvents: "none" },
    },
  });
  await expect(camera.start()).rejects.toThrow("camera source is not mounted");

  camera.mount(renderer, "camera");
  const started = camera.start({ idealWidth: 320, idealHeight: 240 });
  const start = renderer.commands.at(-1);
  expect(start).toMatchObject({
    type: "camera-source",
    id: camera.id,
    action: {
      type: "start",
      constraints: { idealWidth: 320, idealHeight: 240 },
    },
  });
  if (start?.type !== "camera-source" || start.action.type !== "start") {
    throw new Error("missing camera start command");
  }
  renderer.emit({
    type: "camera-start-result",
    id: camera.id,
    requestId: start.action.requestId,
    error: null,
  });
  await started;

  const frame = { width: 320, height: 240, drawTo() {} };
  renderer.commandResults.push({ type: "camera-frame", frame });
  expect(camera.frame()).toBe(frame);
  camera.stop();
  expect(renderer.commands.at(-1)).toMatchObject({
    type: "camera-source",
    id: camera.id,
    action: { type: "stop" },
  });
});

test("WASM-4 console keeps its native launcher behind semantic commands", () => {
  const renderer = new RecordingRenderer();
  const requests: string[] = [];
  const console = new Wasm4Console().onOpenFileRequested(() => requests.push("open"));

  expect(console.snapshot()).toMatchObject({
    kind: "wasm4-console",
    state: {
      layout: {
        grow: 1,
        minWidth: { unit: "px", value: 0 },
        minHeight: { unit: "px", value: 0 },
        position: "relative",
      },
    },
  });

  console.mount(renderer, "wasm4");
  const bytes = new Uint8Array([0, 97, 115, 109]);
  console.openCart(bytes, "wasm4-test");
  expect(renderer.commands.at(-1)).toEqual({
    type: "wasm4-console",
    id: console.id,
    action: { type: "open-cart", bytes, diskName: "wasm4-test" },
  });
  renderer.emit({ type: "wasm4-open-file", id: console.id });
  expect(requests).toEqual(["open"]);
  console.showError("bad cart");
  expect(renderer.commands.at(-1)).toEqual({
    type: "wasm4-console",
    id: console.id,
    action: { type: "show-error", message: "bad cart" },
  });
});

test("Flash console keeps its catalog and Ruffle player behind semantic commands", () => {
  const renderer = new RecordingRenderer();
  const requests: string[] = [];
  const statuses: string[] = [];
  const states: Array<{ name: string | null; started: boolean }> = [];
  const flash = new FlashConsole()
    .onOpenFileRequested(() => requests.push("open"))
    .onStatus((message) => statuses.push(message))
    .onState((state) => states.push(state));

  expect(flash.snapshot()).toMatchObject({
    kind: "flash-console",
    state: {
      layout: {
        grow: 1,
        minWidth: { unit: "px", value: 0 },
        minHeight: { unit: "px", value: 0 },
        position: "relative",
      },
      interactions: { flashOpenFile: true, flashStatus: true, flashState: true },
    },
  });

  flash.mount(renderer, "flash");
  const bytes = new Uint8Array([70, 87, 83]);
  flash.loadMovie(bytes, "movie.swf");
  expect(renderer.commands.at(-1)).toEqual({
    type: "flash-console",
    id: flash.id,
    action: { type: "load-movie", bytes, name: "movie.swf" },
  });
  flash.rewind().play().pause().backToCatalog();
  expect(
    renderer.commands.slice(-4).map((command) => ("action" in command ? command.action.type : "")),
  ).toEqual(["rewind", "play", "pause", "back-to-catalog"]);

  renderer.emit({ type: "flash-open-file", id: flash.id });
  renderer.emit({ type: "flash-status", id: flash.id, message: "movie.swf" });
  renderer.emit({
    type: "flash-state",
    id: flash.id,
    state: { name: "movie.swf", started: true },
  });
  expect(requests).toEqual(["open"]);
  expect(statuses).toEqual(["movie.swf"]);
  expect(states).toEqual([{ name: "movie.swf", started: true }]);
});

test("PDF pages connect to thumbnails through one semantic renderer surface", () => {
  const renderer = new RecordingRenderer();
  const pages = new PdfPages().grow().minH(0);
  const thumbnails = new PdfThumbnails().flexCol().gap(10);

  expect(pages.snapshot().kind).toBe("pdf-pages");
  expect(thumbnails.snapshot().kind).toBe("pdf-thumbnails");

  pages.mount(renderer, "pages");
  thumbnails.mount(renderer, "thumbnails");
  const surface = {} as PdfViewerSurface;
  renderer.commandResults.push({ type: "pdf-viewer-surface", surface });

  expect(pages.connect(thumbnails)).toBe(surface);
  expect(renderer.commands.at(-1)).toEqual({
    type: "pdf-viewer-surface",
    id: pages.id,
    thumbnailsId: thumbnails.id,
  });
});

test("terminal surface keeps xterm behind a byte-duplex capability", () => {
  const renderer = new RecordingRenderer();
  const input: number[][] = [];
  const sizes: Array<{ cols: number; rows: number }> = [];
  const terminal = new TerminalSurface({
    fontFamily: "'VT323', monospace",
    fontSize: 16,
    cursorBlink: true,
    convertEol: false,
    scrollback: 2000,
  })
    .onData((bytes) => input.push([...bytes]))
    .onTerminalResize((size) => sizes.push(size));

  expect(terminal.snapshot()).toMatchObject({
    kind: "terminal-surface",
    state: {
      content: {
        terminalSurface: {
          fontFamily: "'VT323', monospace",
          fontSize: 16,
          cursorBlink: true,
          convertEol: false,
          scrollback: 2000,
        },
      },
      interactions: { terminalData: true, terminalResize: true },
    },
  });
  expect(() => terminal.fit()).toThrow("terminal surface is not mounted");

  terminal.mount(renderer, "terminal-surface");
  const output = new Uint8Array([27, 91, 50, 74]);
  terminal.write(output);
  expect(renderer.commands.at(-1)).toEqual({
    type: "terminal-surface",
    id: terminal.id,
    action: { type: "write", bytes: output },
  });

  renderer.commandResults.push({ type: "terminal-size", size: { cols: 80, rows: 24 } });
  expect(terminal.fit()).toEqual({ cols: 80, rows: 24 });
  terminal.focusTerminal();
  expect(renderer.commands.at(-1)).toEqual({
    type: "terminal-surface",
    id: terminal.id,
    action: { type: "focus" },
  });

  renderer.emit({ type: "terminal-data", id: terminal.id, bytes: new Uint8Array([97]) });
  renderer.emit({ type: "terminal-resize", id: terminal.id, size: { cols: 100, rows: 32 } });
  expect(input).toEqual([[97]]);
  expect(sizes).toEqual([{ cols: 100, rows: 32 }]);
});

test("trusted documents and navigation groups remain closed retained composition", () => {
  const renderer = new RecordingRenderer();
  const canBack = signal(false);
  const links: string[] = [];
  const calls: string[] = [];
  const document = new HtmlDocument("markdown")
    .document('<div class="md-doc"><a href="help://tasks">Tasks</a></div>')
    .onLink((href) => links.push(href));
  const nav = new NavGroup({
    back: { tooltip: "Back", enabled: canBack, onClick: () => calls.push("back") },
    forward: { tooltip: "Forward", enabled: () => false, onClick: () => calls.push("forward") },
    home: { tooltip: "Home", onClick: () => calls.push("home") },
    gap: 2,
  });
  const root = new Box().child(nav).child(document);
  root.mount(renderer, "help");

  expect(root.snapshot()).toMatchObject({
    children: [
      {
        kind: "box",
        state: { layout: { mode: "row", gap: 2 } },
        children: [
          { kind: "button", state: { control: { enabled: false } } },
          { kind: "button", state: { control: { enabled: false } } },
          { kind: "button", state: { control: { enabled: true } } },
        ],
      },
      {
        kind: "html-document",
        state: {
          content: {
            htmlProfile: "markdown",
            htmlDocument: '<div class="md-doc"><a href="help://tasks">Tasks</a></div>',
          },
          interactions: { link: true },
        },
      },
    ],
  });
  expect(renderer.emit({ type: "link", id: document.id, href: "help://tasks" })).toEqual({
    type: "consume",
  });
  expect(links).toEqual(["help://tasks"]);
  canBack.set(true);
  expect(nav.backBtn.state.control.enabled).toBe(true);
  root.dispose();
});

test("retained SplitView composes a clamped pixel divider with stable pane identity", () => {
  const renderer = new RecordingRenderer();
  const paneA = new Box().grow();
  const paneB = new Box().grow();
  const split = new SplitView(paneA, paneB, {
    defaultPx: 120,
    min: 80,
    max: 200,
  });
  const divider = split.divider;
  const line = divider.childNodes[0];
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const bounds = { left: 116, top: 0, right: 125, bottom: 240, width: 9, height: 240 };
  const drag = (phase: "start" | "move" | "end", deltaX: number) => ({
    type: "drag" as const,
    id: divider.id,
    phase,
    pointerId: 4,
    pointerType: "mouse" as const,
    startX: 120,
    startY: 20,
    clientX: 120 + deltaX,
    clientY: 20,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds,
    modifiers,
  });
  const measured = (width: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: width, bottom: 240, width, height: 240 },
  });

  expect(split.childNodes).toEqual([paneA, divider, paneB]);
  expect(paneA.state.layout).toMatchObject({
    grow: 0,
    shrink: 0,
    basis: { unit: "px", value: 120 },
    width: { unit: "px", value: 120 },
  });
  expect(divider.state.layout).toMatchObject({
    width: { unit: "px", value: 9 },
    margin: { top: 0, right: -4, bottom: 0, left: -4 },
  });
  expect(divider.state.paint).toMatchObject({ cursor: "col-resize", touchAction: "none" });
  expect(divider.state.semantics).toMatchObject({
    role: "separator",
    orientation: "vertical",
    focusable: true,
    tabIndex: 0,
    valueNow: 120,
    valueMin: 80,
    valueMax: 200,
  });
  expect(line.state.layout).toMatchObject({
    position: "absolute",
    top: { unit: "px", value: 0 },
    bottom: { unit: "px", value: 0 },
    left: { unit: "px", value: 4 },
    width: { unit: "px", value: 1 },
  });

  split.mount(renderer, "retained-split-px");
  renderer.commandResults.push(measured(120));
  expect(renderer.emit(drag("start", 0))).toEqual({ type: "prevent-default" });
  expect(line.state.paint.background).toEqual({ token: "accent", opacity: 0.6 });
  renderer.emit(drag("move", 100));
  expect(paneA.state.layout.width).toEqual({ unit: "px", value: 200 });
  expect(renderer.emit(drag("end", 100))).toEqual({ type: "consume" });
  expect(line.state.paint.background).toEqual({ token: "accent", opacity: 0.3 });
  expect(split.childNodes).toEqual([paneA, divider, paneB]);

  renderer.commandResults.push(measured(200));
  expect(
    renderer.emit({
      type: "key",
      id: divider.id,
      kind: "down",
      key: "ArrowLeft",
      code: "ArrowLeft",
      repeat: false,
      composing: false,
      modifiers,
    }),
  ).toEqual({ type: "prevent-default" });
  expect(paneA.state.layout.width).toEqual({ unit: "px", value: 192 });
  expect(divider.state.semantics.valueNow).toBe(192);
  split.dispose();
});

test("retained SplitView supports fixed far panes, ratio axes, and reactive collapse", () => {
  const renderer = new RecordingRenderer();
  const fixedA = new Box().grow();
  const fixedB = new Box().grow();
  const fixed = new SplitView(fixedA, fixedB, {
    axis: "y",
    fixedPane: "b",
    defaultPx: 100,
    min: 60,
    max: 180,
  });
  const fixedDivider = fixed.divider;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const dragBounds = { left: 0, top: 296, right: 400, bottom: 305, width: 400, height: 9 };
  const drag = (id: RetainedNode["id"], phase: "start" | "end", deltaY: number) => ({
    type: "drag" as const,
    id,
    phase,
    pointerId: 5,
    pointerType: "mouse" as const,
    startX: 20,
    startY: 300,
    clientX: 20,
    clientY: 300 + deltaY,
    deltaX: 0,
    deltaY,
    stepX: 0,
    stepY: deltaY,
    bounds: dragBounds,
    modifiers,
  });
  const measured = (width: number, height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top: 0, right: width, bottom: height, width, height },
  });

  expect(fixedB.state.layout.height).toEqual({ unit: "px", value: 100 });
  expect(fixedDivider.state.paint.cursor).toBe("row-resize");
  expect(fixedDivider.state.semantics.orientation).toBe("horizontal");
  fixed.mount(renderer, "retained-split-fixed-b");
  renderer.commandResults.push(measured(400, 100));
  renderer.emit(drag(fixedDivider.id, "start", 0));
  renderer.emit(drag(fixedDivider.id, "end", 30));
  expect(fixedB.state.layout.height).toEqual({ unit: "px", value: 70 });
  fixed.dispose();

  const showA = signal(true);
  const showB = signal(true);
  const ratioA = new Box().grow();
  const ratioB = new Box().grow();
  const ratio = new SplitView(ratioA, ratioB, {
    mode: "ratio",
    axis: "y",
    defaultRatio: 0.35,
    min: 0.2,
    max: 0.8,
  })
    .bindShowA(showA)
    .bindShowB(showB);
  const ratioDivider = ratio.divider;
  ratio.mount(renderer, "retained-split-ratio");
  expect(ratioA.state.layout.basis).toEqual({ unit: "percent", value: 35 });
  expect(ratioDivider.state.semantics).toMatchObject({
    orientation: "horizontal",
    valueNow: 35,
    valueMin: 20,
    valueMax: 80,
  });

  renderer.commandResults.push(measured(400, 140));
  renderer.emit(drag(ratioDivider.id, "start", 0));
  renderer.commandResults.push(measured(400, 400));
  renderer.emit(drag(ratioDivider.id, "end", 300));
  expect(ratioA.state.layout.basis).toEqual({ unit: "percent", value: 80 });

  showB.set(false);
  expect(ratioB.state.layout.hidden).toBe(true);
  expect(ratioDivider.state.layout.hidden).toBe(true);
  expect(ratioA.state.layout).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: { unit: "px", value: 0 },
  });
  showB.set(true);
  expect(ratioA.state.layout.basis).toEqual({ unit: "percent", value: 35 });
  showA.set(false);
  expect(ratioA.state.layout.hidden).toBe(true);
  expect(ratioDivider.state.layout.hidden).toBe(true);
  showA.set(true);
  expect(ratioDivider.state.layout.hidden).toBe(false);

  expect(
    renderer.emit({
      type: "key",
      id: ratioDivider.id,
      kind: "down",
      key: "ArrowDown",
      code: "ArrowDown",
      repeat: false,
      composing: false,
      modifiers,
    }),
  ).toEqual({ type: "prevent-default" });
  expect(ratioA.state.layout.basis).toEqual({ unit: "percent", value: 37 });
  ratio.dispose();
});

test("retained toolbar and master-detail recipes compose only retained base widgets", () => {
  const action = new LabeledToolButton("toolcase", "Settings");
  expect(action.snapshot()).toMatchObject({
    kind: "button",
    state: {
      layout: { mode: "column", gap: 3, minWidth: { unit: "px", value: 56 } },
      paint: {
        recipe: "ghost-button",
        typography: { lineHeight: 1 },
        states: { hover: { border: { width: 1 } }, pressed: { border: { width: 1 } } },
      },
      content: { tooltip: "Settings" },
      semantics: { role: "button", label: "Settings" },
    },
    children: [
      { kind: "icon", state: { content: { icon: "toolcase" } } },
      { kind: "label", state: { content: { text: "Settings" } } },
    ],
  });

  const listHeader = new Toolbar().text("Machines");
  const detailHeader = new Label("Details");
  const list = new Box().text("List");
  const detail = new Box().text("Detail");
  const frame = new ListDetail(list, detail, {
    listHeader,
    detailHeader,
    mode: "px",
    defaultPx: 200,
    min: 150,
    max: 400,
  });
  expect(frame.paneA.childNodes).toEqual([listHeader, list]);
  expect(frame.paneB.childNodes).toEqual([detailHeader, detail]);
  expect(frame.paneA.state.layout).toMatchObject({
    width: { unit: "px", value: 200 },
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 0 },
  });
  expect(frame.paneB.state.paint.background).toEqual({ token: "accent", opacity: 0.04 });
  expect(list.parent).toBe(frame.paneA);
  expect(detail.parent).toBe(frame.paneB);

  const bare = new ListDetail(new Box(), new Box(), { detailBg: "none" });
  expect(bare.paneB.state.paint.background).toBeUndefined();
  frame.dispose();
  bare.dispose();
  action.dispose();
});

test("retained grid layout expresses baseline rows and column subgrids", () => {
  const grid = new Box()
    .gridTracks([px(64), autoLength(), fr(1)])
    .gridAutoRows("min-content")
    .items("baseline");
  const row = new Box().subgridColumns().colSpan(3);
  grid.child(row);

  expect(grid.snapshot().state.layout).toMatchObject({
    mode: "grid",
    align: "baseline",
    autoRowTrack: "min-content",
    columnTracks: [px(64), autoLength(), fr(1)],
  });

  const fractionalRows = new Box().gridAutoRows(fr(1));
  expect(fractionalRows.state.layout.autoRowTrack).toEqual(fr(1));

  const ruled = new Box().repeatingLinearGradient(180, [
    { color: transparent(), position: px(0) },
    { color: transparent(), position: px(29) },
    { color: accent(0.18), position: px(29) },
    { color: accent(0.18), position: px(30) },
  ]);
  expect(ruled.state.paint.repeatingLinearGradient).toEqual({
    angleDegrees: 180,
    stops: [
      { color: transparent(), position: px(0) },
      { color: transparent(), position: px(29) },
      { color: accent(0.18), position: px(29) },
      { color: accent(0.18), position: px(30) },
    ],
  });
  expect(row.snapshot().state.layout).toMatchObject({
    mode: "grid",
    columnSubgrid: true,
    columnSpan: 3,
  });

  grid.dispose();
});

test("retained SearchField keeps two-way value, actions, and clear identity", () => {
  const renderer = new RecordingRenderer();
  const value = signal("");
  const entered: string[] = [];
  let escapes = 0;
  const search = new SearchField(value, { placeholder: "Search programs" })
    .spellcheck(false)
    .onEnter((next) => entered.push(next))
    .onEscape(() => escapes++);
  const [icon, input, clear] = search.childNodes;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const key = (value: string) => ({
    type: "key" as const,
    id: input.id,
    kind: "down" as const,
    key: value,
    code: value,
    repeat: false,
    composing: false,
    modifiers,
  });
  const press = (id: RetainedNode["id"]) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 8,
    clientY: 8,
    clickCount: 1,
    pointerType: "mouse" as const,
    bounds: { left: 0, top: 0, right: 16, bottom: 16, width: 16, height: 16 },
    modifiers,
  });

  expect(icon.state.content.icon).toBe("search");
  expect(input.state).toMatchObject({
    control: { value: "", placeholder: "Search programs", spellcheck: false },
    semantics: { label: "Search programs" },
  });
  expect(clear.state.layout.hidden).toBe(true);
  search.mount(renderer, "retained-search-field");

  renderer.emit({ type: "input", id: input.id, value: "alpha" });
  expect(value.get()).toBe("alpha");
  expect(clear.state.layout.hidden).toBe(false);
  expect(search.childNodes).toEqual([icon, input, clear]);
  value.set("beta");
  expect(input.state.control.value).toBe("beta");
  renderer.emit(key("Enter"));
  renderer.emit(key("Escape"));
  expect(entered).toEqual(["beta"]);
  expect(escapes).toBe(1);

  expect(renderer.emit(press(clear.id))).toEqual({ type: "ignored" });
  expect(value.get()).toBe("");
  expect(clear.state.layout.hidden).toBe(true);
  expect(renderer.commands.at(-1)).toEqual({ type: "focus", id: input.id, preventScroll: false });
  expect(search.childNodes).toEqual([icon, input, clear]);
  search.dispose();
});

test("retained Sidebar composes accessible signal-selected navigation rows", () => {
  const renderer = new RecordingRenderer();
  const current = signal<string | null>("all");
  const changes: string[] = [];
  const contexts: string[] = [];
  const trailing = new Label("new");
  const extra = new Label("Nothing else");
  const sidebar = new Sidebar(
    [
      {
        header: "Categories",
        items: [
          { id: "all", label: "All Programs", count: 12 },
          {
            id: "games",
            label: new Label("Games").ellipsis(),
            trailing,
            onContext: (event) => contexts.push(`${event.clientX}:${event.clientY}`),
          },
          { id: "empty", label: "No programs", disabled: true },
        ],
        extra,
      },
    ],
    current,
    { onChange: (value) => changes.push(value) },
  );
  const section = sidebar.childNodes[0];
  const [header, all, games, disabled, renderedExtra] = section.childNodes;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const bounds = { left: 0, top: 0, right: 180, bottom: 22, width: 180, height: 22 };
  const press = (id: RetainedNode["id"]) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount: 1,
    pointerType: "mouse" as const,
    bounds,
    modifiers,
  });

  expect(sidebar.state.semantics.role).toBe("navigation");
  expect(header).toMatchObject({
    state: {
      content: { text: "Categories" },
      paint: { typography: { size: 11, uppercase: true, letterSpacing: 0.06 } },
    },
  });
  expect(all.state.semantics).toMatchObject({
    role: "button",
    focusable: true,
    tabIndex: 0,
    selected: true,
    disabled: false,
  });
  expect(all.childNodes.map((node) => node.state.content.text)).toEqual(["All Programs", "12"]);
  expect(games.childNodes).toEqual([games.childNodes[0], trailing]);
  expect(disabled.state.semantics).toMatchObject({
    role: "button",
    focusable: false,
    tabIndex: -1,
    disabled: true,
  });
  expect(renderedExtra).toBe(extra);

  sidebar.mount(renderer, "retained-sidebar");
  renderer.emit(press(games.id));
  expect(current.get()).toBe("games");
  expect(all.state.semantics.selected).toBe(false);
  expect(games.state.semantics.selected).toBe(true);
  expect(changes).toEqual(["games"]);
  renderer.emit(press(games.id));
  expect(changes).toEqual(["games", "games"]);
  expect(
    renderer.emit({
      type: "context-press",
      id: games.id,
      clientX: 44,
      clientY: 55,
      modifiers,
    }),
  ).toEqual({ type: "prevent-default" });
  expect(contexts).toEqual(["44:55"]);
  expect(
    renderer.emit({
      type: "key",
      id: all.id,
      kind: "down",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers,
    }),
  ).toEqual({ type: "consume" });
  expect(current.get()).toBe("all");
  expect(changes).toEqual(["games", "games", "all"]);
  expect(renderer.emit(press(disabled.id))).toEqual({ type: "ignored" });
  sidebar.dispose();

  const caption = new SectionHeader("Details").divider();
  expect(caption.state).toMatchObject({
    content: { text: "Details" },
    paint: {
      typography: { size: 12, uppercase: true, letterSpacing: 0.06 },
      borderBottom: { width: 1 },
    },
  });
});

test("retained Canvas records a value-only fixed-backing scene", () => {
  const scene = signal([
    {
      type: "line" as const,
      from: [10, 10] as const,
      to: [20, 30] as const,
      color: rgb(20, 40, 90, 0.95),
      width: 2,
    },
    {
      type: "rectangle" as const,
      origin: [2, 4] as const,
      size: [6, 8] as const,
      fill: rgb(170, 184, 148),
    },
  ]);
  const canvas = new Canvas().backing(140, 140).pixelated().bindScene(scene);
  expect(canvas.snapshot()).toMatchObject({
    kind: "canvas",
    state: {
      content: {
        canvasScene: {
          width: 140,
          height: 140,
          pixelated: true,
          primitives: [
            { type: "line", width: 2 },
            { type: "rectangle", origin: [2, 4], size: [6, 8] },
          ],
        },
      },
    },
  });
  scene.set([]);
  expect(canvas.state.content.canvasScene?.primitives).toHaveLength(0);
  canvas.dispose();
});

test("retained Canvas keeps dynamic blits and pointer lock renderer-owned", () => {
  const renderer = new RecordingRenderer();
  const locks: boolean[] = [];
  const moves: Array<[number, number]> = [];
  const canvas = new Canvas()
    .backing(720, 400)
    .onPointerStream({
      onMove: (sample) => moves.push([sample.movementX, sample.movementY]),
    })
    .onPointerLockChange((locked) => locks.push(locked));
  canvas.mount(renderer, "blit-canvas");

  const bitmap = { close() {} } as ImageBitmap;
  canvas.blitTarget().drawImageBitmap(bitmap, 4, 8);
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "blit-image-bitmap", bitmap, x: 4, y: 8 },
  });

  canvas.setBacking(1024, 768).requestPointerLock();
  expect(renderer.commands.slice(-2)).toEqual([
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "set-backing", width: 1024, height: 768 },
    },
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "request-pointer-lock" },
    },
  ]);
  renderer.emit({ type: "canvas-pointer-lock", id: canvas.id, locked: true });
  expect(canvas.isPointerLocked()).toBe(true);
  expect(locks).toEqual([true]);

  renderer.emit({
    type: "pointer",
    id: canvas.id,
    phase: "move",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 0,
    detail: 0,
    clientX: 100,
    clientY: 80,
    movementX: 7,
    movementY: -3,
    pressure: 0,
    bounds: { left: 0, top: 0, right: 720, bottom: 400, width: 720, height: 400 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(moves).toEqual([[7, -3]]);
  canvas.exitPointerLock();
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "exit-pointer-lock" },
  });
});

test("retained StatusToggle binds pressed state, icon, tooltip, and activation", () => {
  const renderer = new RecordingRenderer();
  const muted = signal(false);
  const toggle = new StatusToggle(muted, {
    icon: (on) => (on ? "volume-x" : "volume-2"),
    tipOn: "Unmute",
    tipOff: "Mute",
  });
  toggle.mount(renderer, "status-toggle");
  expect(toggle.state).toMatchObject({
    semantics: { pressed: false, label: "Mute" },
    content: { tooltip: "Mute" },
  });
  expect(toggle.childNodes[0].state.content.icon).toBe("volume-2");
  renderer.emit({
    type: "press",
    id: toggle.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(muted.get()).toBe(true);
  expect(toggle.state).toMatchObject({
    semantics: { pressed: true, label: "Unmute" },
    content: { tooltip: "Unmute" },
  });
  expect(toggle.childNodes[0].state.content.icon).toBe("volume-x");
  toggle.dispose();
});

test("retained ViewToggle preserves joined geometry and ignores repeat picks", () => {
  const renderer = new RecordingRenderer();
  const current = signal<"list" | "icons">("icons");
  const changes: string[] = [];
  const toggle = new RViewToggle(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
    ],
    current,
    { onChange: (value) => changes.push(value) },
  );
  const [list, icons] = toggle.childNodes;

  expect(toggle.snapshot()).toMatchObject({
    state: {
      layout: { mode: "row", align: "stretch", grow: 0, shrink: 0 },
      paint: { background: { token: "accent", opacity: 0.06 } },
    },
    children: [
      {
        state: {
          layout: { width: { unit: "px", value: 28 } },
          semantics: { label: "List view", pressed: false },
        },
      },
      {
        state: {
          layout: { width: { unit: "px", value: 28 } },
          semantics: { label: "Icon view", pressed: true },
        },
      },
    ],
  });

  toggle.mount(renderer, "view-toggle-test");
  const press = (id: RetainedNode["id"]) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    pointerType: "mouse" as const,
    bounds: { left: 0, top: 0, right: 28, bottom: 28, width: 28, height: 28 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  renderer.emit(press(list.id));
  expect(current.get()).toBe("list");
  expect(list.state.semantics.pressed).toBe(true);
  expect(icons.state.semantics.pressed).toBe(false);
  expect(changes).toEqual(["list"]);
  renderer.emit(press(list.id));
  expect(changes).toEqual(["list"]);
  toggle.dispose();
});

test("retained toolbar leaves preserve compact icon and menu semantics", async () => {
  const renderer = new RecordingRenderer();
  const iconButton = new RIconButton("search", "Find").iconSize(14);
  let menuReads = 0;
  const menuButton = new RMenuButton("File").menu(() => {
    menuReads += 1;
    return [];
  });
  const toolbar = new Toolbar().child(iconButton).child(menuButton);

  expect(iconButton.snapshot()).toMatchObject({
    state: {
      layout: { minWidth: { unit: "px", value: 28 } },
      semantics: { label: "Find" },
    },
    children: [
      {
        state: {
          layout: {
            width: { unit: "px", value: 14 },
            height: { unit: "px", value: 14 },
          },
          content: { icon: "search" },
        },
      },
    ],
  });
  expect(menuButton.snapshot()).toMatchObject({
    state: {
      content: { text: "File" },
      semantics: { role: "button", expanded: false },
    },
    children: [{ state: { content: { text: "▾" } } }],
  });

  toolbar.mount(renderer, "toolbar-leaves-test");
  renderer.emit({
    type: "press",
    id: menuButton.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    pointerType: "mouse",
    bounds: { left: 4, top: 4, right: 60, bottom: 28, width: 56, height: 24 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await Promise.resolve();
  expect(menuReads).toBe(1);
  expect(menuButton.snapshot().state.semantics.expanded).toBe(false);
  toolbar.dispose();
});

test("retained SelectList preserves keyed rows through updates and empty state", () => {
  const renderer = new RecordingRenderer();
  const firstLeading = new Dot(7).bg(accent());
  const items = signal<Array<{ id: string; label: string; leading?: InstanceType<typeof Dot> }>>([
    { id: "alpha", label: "Alpha", leading: firstLeading },
    { id: "beta", label: "Beta" },
  ]);
  const current = signal<string | null>("beta");
  const changes: string[] = [];
  const list = new RSelectList(items, current, {
    empty: "Nothing here",
    onChange: (id) => changes.push(id),
  });
  const [alpha, beta] = list.childNodes;

  expect(list.snapshot()).toMatchObject({
    state: { semantics: { role: "listbox" } },
    children: [
      {
        state: { semantics: { role: "option", selected: false } },
        children: [
          { state: { layout: { width: { unit: "px", value: 7 } } } },
          { state: { content: { text: "Alpha" } } },
        ],
      },
      {
        state: { semantics: { role: "option", selected: true } },
        children: [{ state: { content: { text: "Beta" } } }],
      },
    ],
  });

  list.mount(renderer, "select-list-test");
  items.set([
    { id: "beta", label: "Beta renamed" },
    { id: "alpha", label: "Alpha", leading: firstLeading },
  ]);
  expect(list.childNodes[0]).toBe(beta);
  expect(list.childNodes[1]).toBe(alpha);
  expect(list.childNodes[0].childNodes[0].snapshot().state.content.text).toBe("Beta renamed");

  renderer.emit({
    type: "press",
    id: alpha.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    pointerType: "mouse",
    bounds: { left: 0, top: 0, right: 100, bottom: 22, width: 100, height: 22 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(changes).toEqual(["alpha"]);
  current.set("alpha");
  expect(alpha.snapshot().state.semantics.selected).toBe(true);

  items.set([]);
  expect(list.childNodes).toHaveLength(1);
  expect(list.childNodes[0].snapshot()).toMatchObject({
    state: {
      content: { text: "Nothing here" },
      paint: { typography: { align: "center", italic: true } },
    },
  });
  list.dispose();
});

test("retained links and host glyphs keep navigation and metrics semantic", () => {
  const link = new RLink("https://example.com/source", "Example");
  const accented = new RLink("https://example.com/accented", "Accented", { accented: true });
  const glyph = new RGlyph(
    { base: "px-file", overlay: "px-share" },
    { box: 22, icon: 18, overlay: 9, overlayOffset: 1, badge: 8, accent: 0.7, isShared: true },
  ).inheritForeground();

  expect(link.snapshot()).toMatchObject({
    kind: "link",
    state: {
      content: { text: "Example", externalHref: "https://example.com/source" },
      paint: { recipe: "link" },
      semantics: { role: "link" },
    },
  });
  expect(accented.snapshot().state.paint.foreground).toEqual(accent());
  expect(glyph.snapshot()).toMatchObject({
    kind: "glyph",
    state: {
      content: {
        glyph: {
          spec: { base: "px-file", overlay: "px-share" },
          metrics: {
            box: 22,
            icon: 18,
            overlay: 9,
            overlayOffset: 1,
            badge: 8,
            accent: 0.7,
          },
          inheritForeground: true,
          isAlias: false,
          isShared: true,
          isSyncing: false,
        },
      },
    },
  });
  glyph.glyphMetrics({ box: 14, icon: 14 });
  expect(glyph.snapshot().state.content.glyph?.metrics).toEqual({ box: 14, icon: 14 });
  glyph.spec({ fileImg: "/detected.png" }).syncing(true);
  expect(glyph.snapshot().state.content.glyph).toMatchObject({
    spec: { fileImg: "/detected.png" },
    isShared: true,
    isSyncing: true,
  });
});

test("retained Img preserves defaults and repeat load/error lifecycle", () => {
  const renderer = new RecordingRenderer();
  const source = signal<string | null>("/first.png");
  const events: string[] = [];
  const image = new RImg()
    .bindSrc(source)
    .alt("Preview")
    .block()
    .maxW(percent(100))
    .maxH(viewportHeight(60))
    .checkerboardSurface()
    .cursor("zoom-in")
    .onLoad(() => events.push("load"))
    .onError(() => events.push("error"));

  expect(image.snapshot()).toMatchObject({
    kind: "image",
    state: {
      layout: {
        mode: "block",
        width: { unit: "fill" },
        height: { unit: "fill" },
        maxWidth: { unit: "percent", value: 100 },
        maxHeight: { unit: "viewport-height", value: 60 },
      },
      paint: { imageRendering: "pixelated", texture: "checkerboard", cursor: "zoom-in" },
      content: {
        imageSource: "/first.png",
        imageAlt: "Preview",
        imageFit: "contain",
        imageLoading: "lazy",
      },
      interactions: { imageLoad: true, imageError: true },
    },
  });

  image.mount(renderer, "img-test");
  renderer.emit({ type: "image-load", id: image.id });
  renderer.emit({ type: "image-load", id: image.id });
  renderer.emit({ type: "image-error", id: image.id });
  expect(events).toEqual(["load", "load", "error"]);
  source.set(null);
  expect(image.snapshot().state.content.imageSource).toBeUndefined();
  image.dispose();
});

test("retained HtmlView keeps trusted CSS, mobile state, and intents closed", () => {
  const renderer = new RecordingRenderer();
  const intents: Array<{ name: string; value: string }> = [];
  const links: string[] = [];
  const words: Array<{ word: string; x: number; y: number }> = [];
  const view = new RHtmlView()
    .css(".entry { color: red; }")
    .mobileLayout()
    .loadHtml(
      '<a class="entry" data-xref="Rome" href="https://example.com">Rome</a>' +
        '<img data-yore-resource="figure:rome">',
      [
        { key: "figure:rome", state: "loading" },
        { key: "nation:rome", state: "hidden" },
      ],
    )
    .onIntent((intent) => intents.push(intent))
    .onLink((href) => links.push(href))
    .onWordDoubleClick((sample) => words.push(sample));

  expect(view.snapshot()).toMatchObject({
    kind: "html-document",
    state: {
      content: {
        htmlStyles: ".entry { color: red; }",
        htmlMobile: true,
        htmlResources: [
          { key: "figure:rome", state: "loading" },
          { key: "nation:rome", state: "hidden" },
        ],
      },
      interactions: {
        htmlIntent: true,
        htmlPopoverDismiss: true,
        htmlWord: true,
        link: true,
      },
    },
  });

  view.mount(renderer, "html-view-test");
  view.resources([
    { key: "figure:rome", state: "ready", source: "blob:rome" },
    { key: "nation:rome", state: "missing" },
  ]);
  view.openPopover("<strong>Rome</strong>", { x: 40, y: 50, width: 280 });
  expect(view.hasPopover()).toBe(true);
  expect(view.snapshot().state.content).toMatchObject({
    htmlResources: [
      { key: "figure:rome", state: "ready", source: "blob:rome" },
      { key: "nation:rome", state: "missing" },
    ],
    htmlPopover: { html: "<strong>Rome</strong>", x: 40, y: 50, width: 280 },
  });
  renderer.emit({
    type: "html-intent",
    id: view.id,
    intent: { name: "xref", value: "Rome" },
  });
  renderer.emit({ type: "link", id: view.id, href: "https://example.com" });
  renderer.emit({ type: "html-word", id: view.id, word: "Rome", x: 40, y: 50 });
  renderer.emit({ type: "html-popover-dismiss", id: view.id });
  expect(intents).toEqual([{ name: "xref", value: "Rome" }]);
  expect(links).toEqual(["https://example.com"]);
  expect(words).toEqual([{ word: "Rome", x: 40, y: 50 }]);
  expect(view.hasPopover()).toBe(false);
  view.dispose();
});

test("named paint states and typed typography remain closed retained state", () => {
  const selected = signal(false);
  const button = new Button()
    .text("+")
    .colSpan(2)
    .hover((style) => style.bg(accent(0.16)))
    .active((style) => style.bg(accent(0.2)))
    .selected(selected, (style) => style.bg(accent(0.28)).color(fg(1)));
  const display = new Label("13").displayFont().textAlign("right");
  const dialogNote = new Label("Remembered later").dialogNote();
  const linked = new Button("Open")
    .underline(accent(0.4))
    .hover((style) => style.underline(accent(0.95)));
  const modal = new Box().serif().weight(600).backdropBlur(2);
  const focusRow = new Box().focusWithin((style) => style.borderBottom(accent(0.8), 1, "dashed"));
  const handwriting = new Label("Away").handwritingFont();
  const chrome = new Span("Workbench")
    .inlineBlock()
    .translate(ch(2), percent(50))
    .transformOrigin("left", "center")
    .workbenchFont()
    .textShadow(fg(0.4), 1, 2, 3)
    .marquee(4800, 96);
  const pulse = new Box().pulse(1600);
  const overlay = new Box().absolute().inset().flexCol().display("none");
  overlay.display("flex");
  const glyph = signal("volume-2");
  const brightness = signal(1);
  const icon = new Icon("volume-2")
    .bindName(glyph)
    .motion(["brightness"], 220, "ease-out")
    .bindBrightness(brightness);
  const prefixedIcon = new Icon("px-volume-2");
  const hoverChild = new Box()
    .absolute()
    .top(2)
    .right(percent(10))
    .bottom(4)
    .left(6)
    .hidden()
    .bg(background())
    .parentHover((style) => style.opacity(1));

  expect(button.snapshot()).toMatchObject({
    state: {
      layout: { columnSpan: 2 },
      paint: {
        states: {
          hover: { background: accent(0.16) },
          pressed: { background: accent(0.2) },
          selected: { background: accent(0.28), foreground: fg(1) },
        },
      },
      semantics: { selected: false },
    },
  });
  expect(display.snapshot()).toMatchObject({
    state: { paint: { typography: { family: "display", align: "right" } } },
  });
  expect(dialogNote.snapshot()).toMatchObject({
    state: {
      layout: { margin: { top: 8 }, maxWidth: px(340) },
      paint: { foreground: fg(0.6), typography: { size: em(0.85) } },
    },
  });
  expect(linked.snapshot()).toMatchObject({
    state: {
      paint: {
        typography: { underline: true, underlineColor: accent(0.4) },
        states: { hover: { underline: true, underlineColor: accent(0.95) } },
      },
    },
  });
  expect(modal.snapshot()).toMatchObject({
    state: { paint: { backdropBlur: 2, typography: { family: "serif", weight: 600 } } },
  });
  expect(focusRow.snapshot()).toMatchObject({
    state: {
      paint: {
        states: {
          focusWithin: {
            borderBottom: { color: accent(0.8), width: 1, pattern: "dashed" },
          },
        },
      },
    },
  });
  expect(handwriting.snapshot()).toMatchObject({
    state: { paint: { typography: { family: "handwriting" } } },
  });
  expect(chrome.snapshot()).toMatchObject({
    state: {
      layout: { mode: "block", inline: true },
      paint: {
        transform: {
          translateX: ch(2),
          translateY: percent(50),
          originX: "left",
          originY: "center",
        },
        animation: { kind: "marquee", durationMs: 4800, steps: 96 },
        typography: {
          family: "workbench",
          textShadow: { color: fg(0.4), offsetX: 1, offsetY: 2, blur: 3 },
        },
      },
    },
  });
  expect(prefixedIcon.state.content.icon).toBe("volume-2");
  expect(pulse.state.paint.animation).toEqual({ kind: "pulse", durationMs: 1600 });
  expect(overlay.state.layout).toMatchObject({
    position: "absolute",
    mode: "column",
    hidden: false,
  });
  glyph.set("px-volume-x");
  expect(icon.state.content.icon).toBe("volume-x");
  expect(icon.state.paint).toMatchObject({
    brightness: 1,
    motion: { properties: ["brightness"], durationMs: 220, easing: "ease-out" },
  });
  brightness.set(1.8);
  expect(icon.state.paint.brightness).toBe(1.8);
  expect(hoverChild.snapshot()).toMatchObject({
    state: {
      layout: {
        position: "absolute",
        top: { unit: "px", value: 2 },
        right: { unit: "percent", value: 10 },
        bottom: { unit: "px", value: 4 },
        left: { unit: "px", value: 6 },
        hidden: true,
      },
      paint: {
        background: background(),
        states: { parentHover: { opacity: 1 } },
      },
    },
  });
  expect(new Button().bg(bgButton()).state.paint.background).toEqual({ token: "button" });

  selected.set(true);
  expect(button.state.semantics.selected).toBe(true);
});

test("input surfaces use the closed theme token", () => {
  const card = new Box().bg(bgInput());

  expect(card.snapshot()).toMatchObject({
    state: { paint: { background: { token: "input" } } },
  });
  expect(rHex("#3a7dff", 0.5)).toEqual({ rgb: [58, 125, 255], opacity: 0.5 });
  expect(rHex("#abc")).toEqual({ rgb: [170, 187, 204], opacity: 1 });
  expect(() => rHex("currentColor")).toThrow("invalid retained hex color");
});

test("numeric inputs retain their finite control contract", () => {
  const input = new Input({ bare: true }).numeric({ min: 40, max: 240, step: 1 });
  expect(input.state.control).toMatchObject({
    inputType: "number",
    min: 40,
    max: 240,
    step: 1,
  });
});

test("password inputs retain their semantic control type", () => {
  const input = new Input().password();
  expect(input.state.control.inputType).toBe("password");
});

test("date inputs and radio groups retain their semantic control contracts", () => {
  const date = new Input().type("date");
  const radio = new Radio(true).group("recurrence-end");

  expect(date.state.control.inputType).toBe("date");
  expect(radio.snapshot()).toMatchObject({
    kind: "radio",
    state: {
      control: { checked: true, enabled: true, group: "recurrence-end" },
      semantics: { role: "radio", checked: true },
    },
  });
});

test("fieldset and form rows retain semantic group composition", () => {
  const checkbox = new Checkbox("Snap windows to grid");
  const fieldset = new Fieldset()
    .padT(6)
    .padX(12)
    .padB(10)
    .mT(4)
    .child(new Legend("Window placement"))
    .child(new FormRow("Option", checkbox, { labelWidth: 44, align: "start" }));

  expect(fieldset.snapshot()).toMatchObject({
    kind: "fieldset",
    state: {
      layout: {
        minWidth: { unit: "px", value: 0 },
        paddingTop: 6,
        paddingRight: 12,
        paddingBottom: 10,
        paddingLeft: 12,
        margin: { top: 4, right: 0, bottom: 0, left: 0 },
      },
      semantics: { role: "group" },
    },
    children: [
      { kind: "legend", state: { content: { text: "Window placement" } } },
      {
        kind: "box",
        state: { layout: { mode: "row", align: "start", gap: 8 } },
        children: [
          { state: { content: { text: "Option" }, layout: { width: { unit: "px", value: 44 } } } },
          { id: checkbox.id },
        ],
      },
    ],
  });
});

test("axis padding preserves renderer recipe padding on the other axis", () => {
  expect(new Button().padX(14).snapshot()).toMatchObject({
    state: { layout: { paddingLeft: 14, paddingRight: 14 } },
  });
  expect(new Button().padY(5).snapshot()).toMatchObject({
    state: { layout: { paddingTop: 5, paddingBottom: 5 } },
  });
});

test("ghost radio buttons keep typed RGB, checked state, and focus outline", () => {
  const checked = signal(true);
  const purple = rgb(140, 75, 195);
  const swatch = new GhostButton()
    .bg(transparent())
    .radioControl()
    .bindCheckedState(checked)
    .selected(checked, (style) => style.bg(purple))
    .focusStyle((style) => style.outline(purple, 2, 1));

  expect(swatch.snapshot()).toMatchObject({
    kind: "button",
    state: {
      paint: {
        recipe: "ghost-button",
        background: { rgb: [0, 0, 0], opacity: 0 },
        states: {
          selected: { background: purple },
          focus: { outline: { color: purple, width: 2, offset: 1 } },
        },
      },
      semantics: { role: "radio", checked: true, selected: true },
    },
  });
});

test("retained controls synchronize typed native value events", () => {
  const renderer = new RecordingRenderer();
  const changes: Array<boolean | number | string> = [];
  const checkbox = new Checkbox().ariaLabel("Complete").onChange((value) => changes.push(value));
  const slider = new Slider(25, 0, 100, 5).onInput((value) => changes.push(value));
  const select = new Select([
    { value: "all", label: "All" },
    { value: "done", label: "Completed" },
  ])
    .value("done")
    .onChange((value) => changes.push(value));
  const root = new Box().children([
    new TextArea().value("Notes"),
    checkbox,
    slider,
    select,
    new Progress(0.4, 1),
  ]);
  root.mount(renderer, "controls");

  renderer.emit({ type: "change", id: checkbox.id, value: "on", checked: true });
  renderer.emit({ type: "input", id: slider.id, value: "40" });

  expect(changes).toEqual([true, 40]);
  expect(checkbox.state.control.checked).toBe(true);
  expect(checkbox.state.semantics.checked).toBe(true);
  expect(slider.state.control.value).toBe("40");
  expect(select.getValue()).toBe("done");
  expect(root.snapshot().children).toMatchObject([
    { kind: "text-area", state: { control: { value: "Notes" } } },
    { kind: "checkbox" },
    { kind: "slider", state: { control: { min: 0, max: 100, step: 5 } } },
    {
      kind: "box",
      state: {
        paint: { recipe: "select" },
        semantics: { role: "button", expanded: false },
      },
      children: [
        { kind: "text-run", state: { content: { text: "Completed" } } },
        {
          kind: "text-run",
          state: { paint: { maskImage: expect.stringContaining("chevron-down-2.svg") } },
        },
      ],
    },
    { kind: "progress", state: { control: { progress: 0.4, max: 1 } } },
  ]);
});

test("retained text areas preserve selection edits and DOM-free key prevention", () => {
  const renderer = new RecordingRenderer();
  const inputs: string[] = [];
  const area = new TextArea()
    .value("Hello")
    .rows(3)
    .autoGrow(5)
    .resizable("vertical")
    .onInput((value) => inputs.push(value))
    .onKeyDown((key) => {
      if (key.key === "Enter" && !key.shift) key.preventDefault();
    });
  area.mount(renderer, "text-area");

  renderer.commandResults.push({
    type: "text-selection",
    selection: { start: 1, end: 4, direction: "forward" },
  });
  expect(area.getSelection()).toEqual({ from: 1, to: 4 });

  area.editValue("Hello world", 11);
  expect(area.getValue()).toBe("Hello world");
  expect(inputs).toEqual(["Hello world"]);
  expect(renderer.commands.at(-1)).toEqual({
    type: "set-text-selection",
    id: area.id,
    selection: { start: 11, end: 11 },
  });
  expect(
    renderer.emit({
      type: "key",
      id: area.id,
      kind: "down",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    }),
  ).toEqual({ type: "prevent-default" });
  expect(area.snapshot().state).toMatchObject({
    layout: { resize: "vertical" },
    control: { value: "Hello world", rows: 3, autoGrowRows: 5 },
  });
});

test("grouped selects and bound slider ranges stay semantic", () => {
  const sliderValue = signal(0);
  const slider = new Slider({ min: -100, max: 100, step: 5 }).bindValue(sliderValue);
  const select = new Select([
    { header: "SAM" },
    { value: "sam", label: "1982 robot" },
    { header: "eSpeak" },
    { value: "espeak", label: "classic synth", trailingIcon: "star-solid" },
  ]).value("espeak");

  expect(select.snapshot()).toMatchObject({
    kind: "box",
    state: {
      paint: { recipe: "select" },
      semantics: { role: "button", focusable: true, tabIndex: 0, expanded: false },
    },
    children: [
      { kind: "text-run", state: { content: { text: "classic synth" } } },
      {
        kind: "text-run",
        state: { paint: { maskImage: expect.stringContaining("chevron-down-2.svg") } },
      },
    ],
  });
  expect(slider.snapshot()).toMatchObject({
    state: { control: { value: "0", min: -100, max: 100, step: 5 } },
  });
  sliderValue.set(35);
  expect(slider.state.control.value).toBe("35");
});

test("pill segmented controls preserve joined geometry and ignore repeat picks", () => {
  const renderer = new RecordingRenderer();
  const current = signal<"month" | "week">("month");
  const changes: string[] = [];
  const segmented = new Segmented(
    [
      { value: "month", label: "Month" },
      { value: "week", label: "Week" },
    ],
    current,
    { variant: "pill", onChange: (value) => changes.push(value) },
  );
  const [month, week] = segmented.childNodes;
  const pressSegment = (id: RetainedNode["id"]) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    pointerType: "mouse" as const,
    bounds: { left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  expect(segmented.snapshot()).toMatchObject({
    state: { paint: { recipe: "segmented-pill-bar" } },
    children: [
      {
        state: {
          paint: { recipe: "segmented-pill-item" },
          semantics: { pressed: true },
        },
      },
      {
        state: {
          paint: { recipe: "segmented-pill-item" },
          semantics: { pressed: false },
        },
      },
    ],
  });

  segmented.mount(renderer, "pill-segmented-test");
  renderer.emit(pressSegment(week.id));
  expect(current.get()).toBe("week");
  expect(month.state.semantics.pressed).toBe(false);
  expect(week.state.semantics.pressed).toBe(true);
  expect(changes).toEqual(["week"]);
  renderer.emit(pressSegment(week.id));
  expect(changes).toEqual(["week"]);
  segmented.dispose();
});

test("gradient copy, hidden bindings, and progress modes stay semantic", () => {
  const hidden = signal(false);
  const copy = new Label("First\nSecond").preLine().tabularNums().bindHidden(hidden);
  const progress = new Progress().chunky();
  const root = new Box()
    .wFull()
    .linearGradient(160, [{ color: accent(0.85) }, { color: accent(0.45) }])
    .children([copy, progress]);

  expect(root.snapshot()).toMatchObject({
    state: {
      layout: { width: { unit: "fill" } },
      paint: {
        linearGradient: {
          angleDegrees: 160,
          stops: [{ color: accent(0.85) }, { color: accent(0.45) }],
        },
      },
    },
    children: [
      {
        state: {
          layout: { hidden: false },
          paint: { typography: { preLine: true, tabularNumbers: true } },
        },
      },
      {
        kind: "progress",
        state: {
          layout: { height: { unit: "px", value: 18 } },
          paint: { recipe: "progress-chunky" },
          control: { progress: null, max: 100 },
        },
      },
    ],
  });
  expect(progress.isIndeterminate()).toBe(true);
  progress.fraction(0.62);
  expect(progress.currentValue()).toBe(62);
  expect(progress.state.control.progress).toBe(62);
  progress.value(null);
  expect(progress.isIndeterminate()).toBe(true);
  progress.value(Number.NaN);
  expect(progress.currentValue()).toBe(0);
  hidden.set(true);
  expect(copy.state.layout.hidden).toBe(true);
});

test("throbber keeps fixed glyph metrics and semantic loading state", () => {
  const loading = signal(false);
  const throbber = new Throbber("classicube").bindLoading(loading);

  expect(throbber.snapshot()).toMatchObject({
    state: { paint: { recipe: "throbber" }, semantics: { busy: false } },
    children: [
      {
        kind: "icon",
        state: {
          layout: {
            width: { unit: "px", value: 18 },
            height: { unit: "px", value: 18 },
          },
        },
      },
    ],
  });

  loading.set(true);
  expect(throbber.state.semantics.busy).toBe(true);
});

test("paper windows and ruled notes retain value and read-only state", () => {
  const readOnly = signal(false);
  const chrome = {
    setTitle() {},
    onKey() {},
    activate() {},
    visible: signal(true),
  } as WindowChrome;
  const note = new TextArea().ruledNote().value("Remember the milk").bindReadOnly(readOnly);
  const paper = new Window(chrome).paperSkin().child(note);

  expect(paper.snapshot()).toMatchObject({
    kind: "application-window",
    state: { paint: { recipe: "paper-window" } },
    children: [
      {
        kind: "text-area",
        state: {
          layout: { grow: 1, shrink: 1, basis: { unit: "px", value: 0 } },
          paint: { recipe: "ruled-note" },
          control: { value: "Remember the milk", readOnly: false },
        },
      },
    ],
  });
  expect(note.getValue()).toBe("Remember the milk");
  readOnly.set(true);
  expect(note.state.control.readOnly).toBe(true);
});

test("labeled check controls and edge borders stay semantic", () => {
  const checkbox = new Checkbox("Remember me").checked(true).disabled();
  expect(checkbox.state.paint.cursor).toBe("default");
  const footer = new Box().borderTop(fg(0.15)).borderRight(accent(0.3), 2).child(checkbox);

  expect(footer.snapshot()).toMatchObject({
    state: {
      paint: {
        borderTop: { color: fg(0.15), width: 1, pattern: "solid" },
        borderRight: { color: accent(0.3), width: 2, pattern: "solid" },
      },
    },
    children: [
      {
        kind: "checkbox",
        state: {
          content: { text: "Remember me" },
          layout: { mode: "row", gap: 6 },
          control: { checked: true, enabled: false },
          semantics: { role: "checkbox", checked: true },
        },
      },
    ],
  });
});

test("panel, empty state, and technical text remain typed composition", () => {
  const summary = new Span("A long summary").ellipsis();
  const empty = new EmptyState("Nothing here");
  const panel = new Panel("Script Permissions").technicalFont().child(summary).child(empty);

  expect(panel.snapshot()).toMatchObject({
    state: {
      layout: { mode: "column", gap: 6 },
      paint: {
        background: accent(0.04),
        border: { color: accent(0.3), width: 1, pattern: "solid" },
        typography: { family: "technical" },
      },
    },
    children: [
      {
        state: {
          content: { text: "Script Permissions" },
          paint: { typography: { uppercase: true, letterSpacing: 0.06 } },
        },
      },
      {
        state: {
          content: { text: "A long summary" },
          paint: { typography: { ellipsis: true } },
        },
      },
      {
        state: {
          content: { text: "Nothing here" },
          paint: { pointerEvents: "none", typography: { italic: true, align: "center" } },
        },
      },
    ],
  });

  const width = signal(percent(25));
  const borderless = new Panel("Storage")
    .borderless()
    .motion(["width"], 400, "ease-out")
    .bindWidth(width);
  expect(borderless.state).toMatchObject({
    layout: {
      width: percent(25),
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
    },
    paint: {
      background: transparent(),
      border: { color: transparent(), width: 0, pattern: "solid" },
      motion: { properties: ["width"], durationMs: 400, easing: "ease-out" },
    },
  });
  width.set(percent(60));
  expect(borderless.state.layout.width).toEqual(percent(60));
});

test("empty-state variants preserve inline and legacy overlay geometry", () => {
  expect(new EmptyState("Inline").snapshot()).toMatchObject({
    state: {
      layout: { paddingTop: 18, paddingBottom: 18, paddingLeft: 14, paddingRight: 14 },
      paint: {
        foreground: fg(0.55),
        pointerEvents: "none",
        typography: { italic: true, align: "center", size: 13 },
      },
    },
  });
  expect(new EmptyState("Overlay", { overlay: true }).snapshot()).toMatchObject({
    state: {
      layout: {
        position: "absolute",
        inset: { top: 0, right: 0, bottom: 0, left: 0 },
        mode: "column",
        align: "center",
        justify: "center",
      },
      paint: {
        foreground: fg(0.55),
        typography: { italic: true, align: "center", size: 13 },
      },
    },
  });
  expect(new EmptyState("Padded", { variant: "padded-overlay" }).snapshot()).toMatchObject({
    state: {
      layout: {
        position: "absolute",
        inset: { top: 0, right: 0, bottom: 0, left: 0 },
        mode: "column",
        align: "center",
        justify: "center",
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
      paint: {
        foreground: fg(0.5),
        pointerEvents: "none",
        typography: { italic: true, align: "center" },
      },
    },
  });
});

test("share status keeps its right-push geometry and semantic state palette", () => {
  const status = new ShareStatus();
  expect(status.snapshot()).toMatchObject({
    state: {
      layout: { hidden: true, marginLeft: autoLength() },
    },
  });

  status.show({ role: "peer", state: "connecting", hostName: "Ada", memberCount: 2 });
  expect(status.snapshot()).toMatchObject({
    state: {
      layout: { hidden: false, marginLeft: autoLength() },
      paint: {
        foreground: { token: "share", opacity: 0.7 },
        background: { token: "share", opacity: 0.08 },
        border: { color: { token: "share", opacity: 0.25 }, width: 1, pattern: "solid" },
        typography: { italic: true },
      },
    },
    children: [{ kind: "icon" }, { state: { content: { text: "Connecting…" } } }],
  });

  status.clear();
  expect(status.state.layout.hidden).toBe(true);
  expect(new ShareStatus().mL(10).state.layout).toMatchObject({
    margin: { top: 0, right: 0, bottom: 0, left: 10 },
  });
});

test("tinted secondary buttons use an opaque retained recipe", () => {
  const button = new Button().text("Join").tint();

  expect(button.snapshot()).toMatchObject({
    kind: "button",
    state: {
      content: { text: "Join" },
      paint: { recipe: "tint-button" },
      control: { enabled: true },
      semantics: { role: "button" },
    },
  });
});

test("single-line inputs keep their source-compatible flexible geometry", () => {
  const input = new Input();

  expect(input.snapshot()).toMatchObject({
    kind: "text-field",
    state: {
      layout: {
        grow: 1,
        shrink: 1,
        basis: { unit: "px", value: 0 },
        minWidth: { unit: "px", value: 0 },
        height: { unit: "px", value: 26 },
      },
    },
  });
});

test("flat inputs retain typed compact hover and focus paint", () => {
  const input = new Input({ bare: true }).flat();

  expect(input.snapshot()).toMatchObject({
    state: {
      layout: {
        minWidth: { unit: "px", value: 0 },
        boxSizing: "border-box",
        paddingTop: 4,
        paddingRight: 6,
        paddingBottom: 4,
        paddingLeft: 6,
      },
      paint: {
        foreground: fg(0.9),
        background: bgInput(),
        border: { color: accent(0.4), width: 1, pattern: "solid" },
        typography: { family: "mono", size: 14, letterSpacing: 0.03 },
        states: {
          hover: {
            background: accent(0.06),
            border: { color: accent(0.25), width: 1, pattern: "solid" },
          },
          focus: {
            background: bgWindow(),
            foreground: fg(),
            border: { color: accent(0.55), width: 1, pattern: "solid" },
            outline: { color: accent(0.6), width: 1, pattern: "solid", offset: -1 },
          },
        },
      },
    },
  });
});

test("retained widgets expose closed content-box and resize-cursor state", () => {
  const handle = new RBox().boxContent().cursor("nwse-resize");

  expect(handle.state.layout.boxSizing).toBe("content-box");
  expect(handle.state.paint.cursor).toBe("nwse-resize");
});

test("flex-none clears an earlier zero basis", () => {
  expect(new Input().flexNone().snapshot()).toMatchObject({
    state: {
      layout: {
        grow: 0,
        shrink: 0,
        basis: { unit: "auto" },
        height: { unit: "px", value: 26 },
      },
    },
  });
});

test("list rows compose typed accessory slots around their body", () => {
  const selected = signal(true);
  const leading = new Checkbox();
  const trailing = new Badge("4");
  const row = new ListRow({ leading, trailing, selected, borderBottom: true })
    .selected(selected, (style) => style.border(fg(0.45)))
    .child(new Label("Starfield"));

  expect(row.snapshot()).toMatchObject({
    state: {
      layout: {
        mode: "row",
        align: "center",
        gap: 8,
        paddingTop: 6,
        paddingRight: 10,
        paddingBottom: 6,
        paddingLeft: 10,
      },
      paint: {
        borderBottom: { color: accent(0.15), width: 1, pattern: "solid" },
        states: {
          hover: { background: accent(0.1) },
          selected: {
            background: accent(0.2),
            border: { color: fg(0.45), width: 1, pattern: "solid" },
          },
        },
      },
      semantics: { selected: true },
    },
    children: [
      { id: leading.id },
      { state: { content: { text: "Starfield" } } },
      { id: trailing.id },
    ],
  });
});

test("pointer, wheel, and drag samples route without native event objects", () => {
  const renderer = new RecordingRenderer();
  const samples: string[] = [];
  const target = new Box()
    .onPointer((event) => samples.push(`pointer:${event.phase}:${event.pointerId}`))
    .onWheel((event) => samples.push(`wheel:${event.deltaY}:${event.unit}`))
    .onDrag((event) => samples.push(`drag:${event.phase}:${event.deltaX}:${event.deltaY}`));
  target.mount(renderer, "events");
  const bounds = { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 };
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

  renderer.emit({
    type: "pointer",
    id: target.id,
    phase: "down",
    pointerId: 4,
    pointerType: "pen",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 5,
    clientY: 6,
    pressure: 0.5,
    bounds,
    modifiers,
  });
  renderer.emit({
    type: "wheel",
    id: target.id,
    deltaX: 0,
    deltaY: 12,
    unit: "pixel",
    clientX: 5,
    clientY: 6,
    bounds,
    modifiers,
  });
  renderer.emit({
    type: "drag",
    id: target.id,
    phase: "move",
    pointerId: 4,
    pointerType: "pen",
    startX: 5,
    startY: 6,
    clientX: 13,
    clientY: 16,
    deltaX: 8,
    deltaY: 10,
    stepX: 3,
    stepY: 4,
    bounds,
    modifiers,
  });

  expect(samples).toEqual(["pointer:down:4", "wheel:12:pixel", "drag:move:8:10"]);
  expect(target.state.interactions).toMatchObject({ pointer: true, wheel: true, drag: true });
});

test("outside-press dismissal and felt surfaces stay renderer-owned", () => {
  const renderer = new RecordingRenderer();
  const enabled = signal(false);
  let dismissals = 0;
  const panel = new Box()
    .dialogRegion()
    .feltSurface()
    .bindOutsidePress(enabled, () => dismissals++);
  const root = new Box().child(panel);
  const mounted = root.mount(renderer, "outside-press-test");

  expect(panel.snapshot()).toMatchObject({
    state: {
      paint: { texture: "felt" },
      semantics: { role: "dialog" },
      interactions: { outsidePress: false },
    },
  });
  enabled.set(true);
  expect(panel.state.interactions.outsidePress).toBe(true);
  renderer.emit({ type: "outside-press", id: panel.id, clientX: 10, clientY: 20 });
  expect(dismissals).toBe(1);

  mounted.dispose();
});

test("retained listbox owns semantic popup dismissal without a native surface", () => {
  const renderer = new RecordingRenderer();
  const anchor = new RBox();
  let dismissals = 0;
  const listbox = new RListbox<string>({
    anchor,
    renderRow: (value) => new Label(value),
    onActivate: () => {},
    onDismiss: () => dismissals++,
  });
  const root = new RBox().child(anchor).child(listbox);
  root.mount(renderer, "retained-listbox");

  expect(listbox.snapshot()).toMatchObject({
    kind: "popover",
    state: {
      layout: { position: "fixed", zIndex: 110000 },
      paint: {
        recipe: "listbox",
        opacity: 0,
        pointerEvents: "none",
        transform: { originX: "left", originY: "top" },
      },
      semantics: { role: "listbox" },
      interactions: { outsidePress: true },
    },
  });
  renderer.emit({ type: "outside-press", id: listbox.id, clientX: 10, clientY: 20 });
  expect(dismissals).toBe(1);
  expect(listbox.lifecycle).toBe("disposed");
  expect(root.childNodes).toEqual([anchor]);
  root.dispose();
});

test("keyed List retains rows, updates item signals, and disposes removed scopes", async () => {
  const renderer = new RecordingRenderer();
  const items = signal([
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "c", label: "Gamma" },
  ]);
  const selection = new SelectionModel<string>("multiple");
  const disposed: string[] = [];
  const list = new List(items)
    .key((item) => item.id)
    .selection(selection)
    .row((item) => {
      const id = item.get().id;
      onCleanup(() => disposed.push(id));
      return new Label().bindText(computed(() => item.get().label));
    });
  list.mount(renderer, "list");
  const [rowA, rowB, rowC] = list.childNodes;
  const labelA = rowA.childNodes[0];

  items.set([
    { id: "c", label: "Gamma updated" },
    { id: "a", label: "Alpha updated" },
    { id: "b", label: "Beta updated" },
  ]);
  list.flush();

  expect(list.childNodes).toEqual([rowC, rowA, rowB]);
  expect(rowA.childNodes[0]).toBe(labelA);
  expect(labelA.state.content.text).toBe("Alpha updated");
  selection.select("a");
  renderer.emit({
    type: "key",
    id: list.id,
    kind: "down",
    key: "ArrowDown",
    code: "ArrowDown",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await Promise.resolve();
  expect([...selection.values()]).toEqual(["b"]);
  expect(renderer.commands.at(-1)).toEqual({
    type: "scroll-into-view",
    id: rowB.id,
    block: "nearest",
  });

  items.set([
    { id: "c", label: "Gamma updated" },
    { id: "b", label: "Beta updated" },
  ]);
  expect(rowA.lifecycle).toBe("disposed");
  expect(disposed).toEqual(["a"]);
  list.dispose();
  expect(disposed.sort()).toEqual(["a", "b", "c"]);
});

test("retained VirtualList observes its viewport and keeps overlapping keyed rows", () => {
  const renderer = new RecordingRenderer();
  const values = signal(
    Array.from({ length: 100 }, (_, index) => ({ id: `row-${index}`, label: `Row ${index}` })),
  );
  const disposed: string[] = [];
  const list = new VirtualList(
    values,
    { estimateSize: 20, overscan: 1, key: (value) => value.id },
    (value, index) => {
      const id = value.get().id;
      onCleanup(() => disposed.push(id));
      return new Label().bindText(computed(() => `${index.get()}:${value.get().label}`));
    },
  ).h(60);
  const mounted = list.mount(renderer, "virtual-list");
  const spacer = list.childNodes[0] as RetainedNode;

  expect(list.state.interactions).toMatchObject({ scroll: true, resize: true });
  expect(list.visibleRange()).toEqual({ start: 0, end: 13 });
  expect(spacer.childNodes).toHaveLength(13);
  const first = spacer.childNodes[0];
  const second = spacer.childNodes[1];
  renderer.emit({ type: "resize", id: list.id, width: 240, height: 60 });
  expect(list.visibleRange()).toEqual({ start: 0, end: 4 });
  expect(spacer.childNodes).toHaveLength(4);
  expect(spacer.childNodes[0]).toBe(first);
  expect(spacer.childNodes[1]).toBe(second);

  renderer.emit({ type: "scroll", id: list.id, left: 0, top: 40, width: 240, height: 2000 });
  expect(list.visibleRange()).toEqual({ start: 1, end: 6 });
  expect(spacer.childNodes[0]).toBe(second);
  expect(first.lifecycle).toBe("disposed");

  list.scrollToIndex(50);
  expect(list.visibleRange()).toEqual({ start: 49, end: 54 });
  expect(renderer.commands.at(-1)).toEqual({ type: "scroll-to", id: list.id, left: 0, top: 1000 });
  const row50 = spacer.childNodes[1];
  expect(row50.childNodes[0].state.content.text).toBe("50:Row 50");
  const reordered = values.get().slice();
  [reordered[50], reordered[51]] = [reordered[51], reordered[50]];
  values.set(reordered);
  expect(spacer.childNodes[2]).toBe(row50);
  expect(row50.childNodes[0].state.content.text).toBe("51:Row 50");

  list.scrollToIndex(99);
  expect(list.visibleRange()).toEqual({ start: 96, end: 100 });
  expect(renderer.commands.at(-1)).toEqual({ type: "scroll-to", id: list.id, left: 0, top: 1940 });
  expect(row50.lifecycle).toBe("disposed");

  mounted.dispose();
  expect(disposed).toContain("row-50");
  expect(renderer.unmounts).toHaveLength(1);
});

test("multiple selection supports toggle and anchored ranges", () => {
  const selection = new SelectionModel<string>("multiple");
  selection.select("b");
  selection.selectRange(["a", "b", "c", "d"], "d");
  expect([...selection.values()]).toEqual(["b", "c", "d"]);
  selection.select("c", { toggle: true, additive: true });
  expect([...selection.values()]).toEqual(["b", "d"]);
  selection.clear();
  expect([...selection.values()]).toEqual([]);
});

test("double-click handlers receive the typed click count", () => {
  const renderer = new RecordingRenderer();
  let calls = 0;
  const label = new Label("Edit me").onDoubleClick(() => calls++);
  label.mount(renderer, "test");
  const event = {
    type: "press" as const,
    id: label.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };

  renderer.emit({ ...event, clickCount: 1 });
  renderer.emit({ ...event, clickCount: 2 });

  expect(calls).toBe(1);
});

test("keyed children retain an independent reactive ownership scope", () => {
  const first = { id: "a" };
  const second = { id: "b" };
  const values = signal([first]);
  const alternate = signal(false);
  let renders = 0;
  const parent = bindKeyed(
    new RBox(),
    values,
    (value) => value,
    (value) =>
      bindRetained(() => {
        renders++;
        return new Label(`${value.id}:${alternate.get()}`);
      }),
  );

  expect(renders).toBe(1);
  values.set([first, second]);
  expect(renders).toBe(2);
  alternate.set(true);
  expect(renders).toBe(4);
  parent.dispose();
});

test("tabs, tables, status dots, and notices stay semantic retained composition", () => {
  const current = signal<"general" | "services">("general");
  const dotColor = signal(accent(0.7));
  const simpleTable = new Table()
    .fixedLayout()
    .borderCollapse()
    .child(
      new TableHead().child(new TableRow().child(new TableHeaderCell("Address").align("left"))),
    )
    .child(new TableBody().child(new TableRow().child(new TableCell("fdcb::1").columnSpan(2))));
  const tree = new Box().children([
    new Tabs(
      [
        { value: "general", label: "General" },
        { value: "services", label: "Services" },
      ],
      current,
    ),
    new FieldLabel().child(new Checkbox()).child(new Span("Enable network")),
    new Notice("info").child(new Dot(8).bindColor(dotColor)),
    simpleTable,
  ]);

  expect(tree.snapshot()).toMatchObject({
    children: [
      {
        state: { paint: { recipe: "tabs" }, semantics: { role: "tablist" } },
        children: [
          { state: { paint: { recipe: "tab" }, semantics: { role: "tab", selected: true } } },
          { state: { semantics: { role: "tab", selected: false } } },
        ],
      },
      { kind: "field-label" },
      { children: [{ state: { layout: { width: { unit: "px", value: 8 } } } }] },
      {
        kind: "data-table",
        state: { layout: { tableLayout: "fixed", borderCollapse: true } },
        children: [
          { kind: "table-head" },
          {
            kind: "table-body",
            children: [
              { children: [{ kind: "table-cell", state: { layout: { tableColumnSpan: 2 } } }] },
            ],
          },
        ],
      },
    ],
  });
  current.set("services");
  expect(tree.childNodes[0]?.childNodes[1]?.state.semantics.selected).toBe(true);
});

test("subtle tabs retain compact renderer recipes", () => {
  const current = signal<"write" | "preview">("write");
  const tabs = new Tabs(
    [
      { value: "write", label: "Write" },
      { value: "preview", label: "Preview" },
    ],
    current,
    { variant: "subtle" },
  );

  expect(tabs.snapshot()).toMatchObject({
    state: { paint: { recipe: "tabs-subtle" }, semantics: { role: "tablist" } },
    children: [
      {
        state: {
          paint: { recipe: "tab-subtle" },
          semantics: { role: "tab", selected: true },
        },
      },
      {
        state: {
          paint: { recipe: "tab-subtle" },
          semantics: { role: "tab", selected: false },
        },
      },
    ],
  });
  current.set("preview");
  expect(tabs.childNodes[1]?.state.semantics.selected).toBe(true);
  tabs.dispose();
});

test("Tabs preserves the original subtle option spelling", () => {
  const tabs = new Tabs([{ value: "write", label: "Write" }], signal<"write">("write"), {
    subtle: true,
  });
  expect(tabs.state.paint.recipe).toBe("tabs-subtle");
  expect(tabs.childNodes[0]?.state.paint.recipe).toBe("tab-subtle");
  tabs.dispose();
});

test("retained toolbars expose semantic active and disabled tool buttons", () => {
  const active = signal(false);
  const disabled = signal(false);
  const toolbar = new Toolbar().child(
    new ToolButton().icon("play").bindActive(active).bindDisabled(disabled),
  );
  const button = toolbar.childNodes[0];

  expect(toolbar.snapshot()).toMatchObject({
    state: { paint: { recipe: "toolbar" }, semantics: { role: "toolbar" } },
    children: [
      {
        kind: "button",
        state: {
          paint: { recipe: "tool-button" },
          control: { enabled: true },
          semantics: { role: "button", pressed: false },
        },
        children: [
          {
            state: {
              layout: {
                width: { unit: "px", value: 14 },
                height: { unit: "px", value: 14 },
              },
              content: { icon: "play" },
            },
          },
        ],
      },
    ],
  });
  active.set(true);
  disabled.set(true);
  expect(button.state.semantics.pressed).toBe(true);
  expect(button.state.control.enabled).toBe(false);
  toolbar.dispose();
});

test("retained data tables render headless sorting state into semantic table nodes", () => {
  const rows = signal([
    { id: "b", label: "Beta" },
    { id: "a", label: "Alpha" },
  ]);
  const table = new DataTable<{ id: string; label: string }>()
    .columns([{ id: "label", header: "Service", accessor: (row) => row.label, width: 140 }])
    .bindData(rows)
    .persist("retained-test-services");

  expect(table.snapshot()).toMatchObject({
    children: [
      {
        kind: "data-table",
        children: [
          {
            kind: "table-head",
            children: [
              {
                kind: "table-row",
                children: [
                  {
                    kind: "table-header-cell",
                    state: { paint: { recipe: "data-table-header-sortable" } },
                  },
                ],
              },
            ],
          },
          {
            kind: "table-body",
            children: [
              { kind: "table-row", children: [{ kind: "table-cell" }] },
              { kind: "table-row", children: [{ kind: "table-cell" }] },
            ],
          },
        ],
      },
    ],
  });
  expect(table.visibleRows().map((row) => row.id)).toEqual(["b", "a"]);
  table.dispose();
});

test("retained DataTable resizes and reorders columns through typed drag geometry", () => {
  const renderer = new RecordingRenderer();
  const table = new DataTable<{ name: string; size: number }>()
    .columns([
      { id: "name", header: "Name", accessor: (row) => row.name, width: 100, minWidth: 60 },
      { id: "size", header: "Size", accessor: (row) => row.size, width: 80 },
    ])
    .data([{ name: "Alpha", size: 12 }]);
  table.mount(renderer, "retained-data-table");
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const bounds = { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 };
  const drag = (
    id: RetainedNode["id"],
    phase: "start" | "move" | "end",
    clientX: number,
    deltaX: number,
  ) => ({
    type: "drag" as const,
    id,
    phase,
    pointerId: 3,
    pointerType: "mouse" as const,
    startX: 100,
    startY: 10,
    clientX,
    clientY: 10,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds,
    modifiers,
  });
  const rendered = () => table.childNodes[0];
  const headRow = () => rendered().childNodes[0].childNodes[0];
  const bodyRow = () => rendered().childNodes[1].childNodes[0];

  const firstTable = rendered();
  const nameHeader = headRow().childNodes[0];
  const resizeHandle = nameHeader.childNodes.at(-1) as RetainedNode;
  renderer.emit(drag(resizeHandle.id, "start", 100, 0));
  renderer.emit(drag(resizeHandle.id, "move", 140, 40));
  expect(nameHeader.state.layout.width).toEqual({ unit: "px", value: 140 });
  expect(bodyRow().childNodes[0].state.layout.width).toEqual({ unit: "px", value: 140 });
  renderer.emit(drag(resizeHandle.id, "end", 140, 40));
  expect(firstTable.lifecycle).toBe("disposed");
  expect(headRow().childNodes[0].state.layout.width).toEqual({ unit: "px", value: 140 });

  const nextNameHeader = headRow().childNodes[0];
  const sizeHeader = headRow().childNodes[1];
  const rect = (left: number, right: number) => ({
    type: "rect" as const,
    rect: { left, top: 0, right, bottom: 20, width: right - left, height: 20 },
  });
  renderer.emit(drag(nextNameHeader.id, "start", 20, 0));
  renderer.commandResults.push(rect(0, 240), rect(140, 220));
  renderer.emit(drag(nextNameHeader.id, "move", 210, 190));
  expect(sizeHeader.state.paint.outline).toMatchObject({ width: 1, offset: -1 });
  renderer.commandResults.push(rect(0, 240), rect(140, 220));
  renderer.emit(drag(nextNameHeader.id, "end", 210, 190));
  expect(headRow().childNodes.map((cell) => cell.childNodes[0]?.state.content.text)).toEqual([
    "Size",
    "Name",
  ]);
  expect(bodyRow().childNodes.map((cell) => cell.state.content.text)).toEqual(["12", "Alpha"]);
  table.dispose();
});

test("retained reorder strips route local and cross-strip drops through typed geometry", () => {
  const renderer = new RecordingRenderer();
  const local: string[] = [];
  const adopted: string[] = [];
  const close = new Button().noDrag();
  const first = new Box().w(60).reorderItem("first").child(close);
  const second = new Box().w(60).reorderItem("second");
  const localHost = new Box()
    .flexRow()
    .reorderable({
      onReorder: (source, target, after) => local.push(`${source}:${target}:${after}`),
    })
    .children([first, second]);
  localHost.mount(renderer, "local-reorder");

  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const drag = (
    id: RetainedNode["id"],
    pointerId: number,
    phase: "start" | "move" | "end",
    clientX: number,
    deltaX: number,
  ) => ({
    type: "drag" as const,
    id,
    phase,
    pointerId,
    pointerType: "mouse" as const,
    startX: 20,
    startY: 10,
    clientX,
    clientY: 10,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds: { left: 0, top: 0, right: 60, bottom: 20, width: 60, height: 20 },
    modifiers,
  });
  const rect = (left: number, right: number) => ({
    type: "rect" as const,
    rect: { left, top: 0, right, bottom: 20, width: right - left, height: 20 },
  });

  expect(close.state.interactions.dragBlock).toBe(true);
  renderer.emit(drag(first.id, 6, "start", 20, 0));
  renderer.emit(drag(first.id, 6, "end", 21, 1));
  expect(local).toEqual([]);
  expect(first.state.paint.opacity).toBeUndefined();
  expect(first.state.paint.cursor).toBeUndefined();

  renderer.emit(drag(first.id, 7, "start", 20, 0));
  expect(first.state.paint).toMatchObject({ opacity: 0.4, cursor: "grabbing" });
  renderer.commandResults.push(rect(0, 120), rect(0, 60), rect(60, 120));
  renderer.emit(drag(first.id, 7, "move", 110, 90));
  expect(second.state.paint.borderRight).toMatchObject({ width: 2 });
  renderer.commandResults.push(rect(0, 120), rect(0, 60), rect(60, 120));
  renderer.emit(drag(first.id, 7, "end", 110, 90));
  expect(local).toEqual(["first:second:true"]);
  expect(first.state.paint.opacity).toBeUndefined();
  expect(first.state.paint.cursor).toBeUndefined();
  expect(second.state.paint.borderRight).toBeUndefined();
  localHost.dispose();

  const mime = "application/x-retained-cross-strip";
  const sourceItem = new Box().reorderItem("source");
  const sourceHost = new Box().reorderable({ mime, onReorder: () => undefined }).child(sourceItem);
  const destinationItem = new Box().reorderItem("destination");
  const destinationHost = new Box()
    .reorderable({
      mime,
      onReorder: () => undefined,
      onAdopt: (source, target, after) => adopted.push(`${source}:${target}:${after}`),
    })
    .child(destinationItem);
  sourceHost.mount(renderer, "source-reorder");
  destinationHost.mount(renderer, "destination-reorder");
  const sourceTree = renderer.mounts.at(-2);
  renderer.emit(drag(sourceItem.id, 8, "start", 20, 0), sourceTree);
  renderer.commandResults.push(rect(0, 100), rect(200, 300), rect(200, 300));
  renderer.emit(drag(sourceItem.id, 8, "move", 220, 200), sourceTree);
  expect(destinationItem.state.paint.borderLeft).toMatchObject({ width: 2 });
  renderer.commandResults.push(rect(0, 100), rect(200, 300), rect(200, 300));
  renderer.emit(drag(sourceItem.id, 8, "end", 220, 200), sourceTree);
  expect(adopted).toEqual(["source:destination:false"]);
  expect(destinationItem.state.paint.borderLeft).toBeUndefined();
  sourceHost.dispose();
  destinationHost.dispose();
});

test("tab panes, stat tiles, trees, and icon actions compose without platform handles", () => {
  const current = signal<"status" | "files">("status");
  const status = new Box().child(new StatTile("Peers", signal("3")));
  const files = new Box().child(
    new Tree()
      .nodes([
        {
          id: "/Home",
          label: "Home",
          children: [{ id: "/Home/readme", label: "readme" }],
        },
      ])
      .expanded(["/Home"]),
  );
  const tabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "files", label: "Files", trailing: new Badge().text("1") },
    ],
    current,
  )
    .pane("status", status)
    .pane("files", files);
  const action = new Button().icon("reload", "Refresh");
  const tree = new Box().children([
    tabs,
    status,
    files,
    new InlineCode("/Home").chip(),
    new Spacer(),
    action,
  ]);

  expect(treeBranchIds([{ id: "root", label: "Root", children: [] }])).toEqual(["root"]);
  expect(tree.snapshot()).toMatchObject({
    children: [
      {
        state: { paint: { recipe: "tabs" } },
        children: [{ state: { semantics: { selected: true } } }, { children: [{ kind: "badge" }] }],
      },
      { state: { layout: { hidden: false } } },
      {
        state: { layout: { hidden: true } },
        children: [
          {
            children: [
              { state: { semantics: { role: "treeitem", expanded: true } } },
              { state: { semantics: { role: "treeitem" } } },
            ],
          },
        ],
      },
      { kind: "text-run" },
      { kind: "box", state: { layout: { grow: 1 } } },
      { kind: "button", state: { paint: { recipe: "tint-button" } } },
    ],
  });
  current.set("files");
  expect(files.state.layout.hidden).toBe(false);
  expect(status.state.layout.hidden).toBe(true);
  tree.dispose();
});

test("retained Tree preserves row identity through selection, collapse, reorder, and removal", () => {
  const renderer = new RecordingRenderer();
  const selections: string[] = [];
  const toggles: string[] = [];
  const contexts: string[] = [];
  const keys: string[] = [];
  const home = {
    id: "home",
    label: "Home",
    children: [{ id: "readme", label: "readme.txt", icon: "file" }],
  };
  const shared = { id: "shared", label: "Shared", children: [] };
  const tree = new Tree()
    .nodes([home, shared])
    .expanded(["home"])
    .onSelect((id, kind) => selections.push(`${id}:${kind}`))
    .onToggle((id, expanded) => toggles.push(`${id}:${expanded}`))
    .onContext((detail) => contexts.push(`${detail.kind}:${detail.id}:${detail.x}:${detail.y}`))
    .onKeys((key, preventDefault) => {
      keys.push(key);
      if (key === "Delete") preventDefault();
    });
  tree.mount(renderer, "tree");

  const homeRow = tree.childNodes[0] as RetainedNode;
  const readmeRow = tree.childNodes[1] as RetainedNode;
  const sharedRow = tree.childNodes[2] as RetainedNode;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const bounds = { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 };

  expect(
    renderer.emit({
      type: "press",
      id: readmeRow.id,
      button: 0,
      clientX: 40,
      clientY: 30,
      clickCount: 1,
      bounds,
      modifiers,
    }),
  ).toEqual({ type: "consume" });
  expect(selections).toEqual(["readme:leaf"]);
  expect(readmeRow.state.semantics.selected).toBe(true);
  expect(tree.childNodes[1]).toBe(readmeRow);

  const twisty = homeRow.childNodes[0];
  renderer.emit({
    type: "press",
    id: twisty.id,
    button: 0,
    clientX: 8,
    clientY: 8,
    clickCount: 1,
    bounds,
    modifiers,
  });
  expect(toggles).toEqual(["home:false"]);
  expect(selections).toEqual(["readme:leaf"]);
  expect(tree.childNodes).toEqual([homeRow, sharedRow]);
  expect(readmeRow.lifecycle).toBe("detached");
  tree.expand("home");
  expect(tree.childNodes[1]).toBe(readmeRow);

  tree.nodes([shared, home]);
  expect(tree.childNodes).toEqual([sharedRow, homeRow, readmeRow]);
  renderer.emit({
    type: "context-press",
    id: readmeRow.id,
    clientX: 44,
    clientY: 55,
    modifiers,
  });
  expect(contexts).toEqual(["leaf:readme:44:55"]);
  expect(
    renderer.emit({
      type: "context-press",
      id: tree.id,
      clientX: 10,
      clientY: 180,
      modifiers,
    }),
  ).toEqual({ type: "prevent-default" });
  expect(contexts).toEqual(["leaf:readme:44:55", "root::10:180"]);
  expect(
    renderer.emit({
      type: "key",
      id: tree.id,
      kind: "down",
      key: "Delete",
      code: "Delete",
      repeat: false,
      composing: false,
      modifiers,
    }),
  ).toEqual({ type: "prevent-default" });
  expect(keys).toEqual(["Delete"]);

  tree.nodes([shared]);
  expect(homeRow.lifecycle).toBe("disposed");
  expect(readmeRow.lifecycle).toBe("disposed");
  expect(sharedRow.lifecycle).toBe("mounted");
  tree.dispose();
  expect(sharedRow.lifecycle).toBe("disposed");
});

test("retained IconGrid owns tile selection, activation, spatial navigation, and marquee", () => {
  const renderer = new RecordingRenderer();
  const selections: string[][] = [];
  const opens: string[] = [];
  const contexts: string[] = [];
  const emptyContexts: string[] = [];
  const alphaContent = new Label("Alpha");
  const betaContent = new Label("Beta");
  const disabledContent = new Label("Disabled");
  const grid = new IconGrid()
    .tile(alphaContent, {
      id: "alpha",
      selected: true,
      onOpen: () => opens.push("alpha"),
      onContext: ({ x, y }) => contexts.push(`alpha:${x}:${y}`),
    })
    .tile(betaContent, {
      id: "beta",
      onOpen: () => opens.push("beta"),
    })
    .tile(disabledContent, { id: "disabled", selectable: false })
    .onSelectionChange((ids) => selections.push([...ids]))
    .onEmptyContextMenu(({ x, y }) => emptyContexts.push(`${x}:${y}`));
  grid.mount(renderer, "icon-grid");

  const alpha = grid.childNodes[0] as RetainedNode;
  const beta = grid.childNodes[1] as RetainedNode;
  const disabled = grid.childNodes[2] as RetainedNode;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const bounds = { left: 0, top: 0, right: 60, bottom: 60, width: 60, height: 60 };
  const press = (id: RetainedNode["id"], clickCount: number, pointerType = "mouse" as const) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount,
    pointerType,
    bounds,
    modifiers,
  });

  expect(grid.state.layout).toMatchObject({
    mode: "grid",
    autoFillColumnWidth: 80,
    gap: 8,
    overflowX: "auto",
    overflowY: "auto",
  });
  expect(alpha.state.paint.recipe).toBe("icon-grid-tile");
  expect(alpha.state.interactions.dragBlock).toBe(true);
  expect(alpha.state.semantics.selected).toBe(true);
  expect(disabled.state.paint).toMatchObject({ opacity: 0.45, cursor: "default" });

  renderer.emit(press(beta.id, 1));
  expect([...grid.selectedIds()]).toEqual(["beta"]);
  expect(selections).toEqual([["beta"]]);
  expect(beta.state.semantics.selected).toBe(true);
  expect(alpha.state.semantics.selected).toBe(false);
  renderer.emit(press(beta.id, 2));
  renderer.emit(press(alpha.id, 1, "touch"));
  expect(opens).toEqual(["beta", "alpha"]);

  renderer.emit({
    type: "context-press",
    id: alpha.id,
    clientX: 44,
    clientY: 55,
    modifiers,
  });
  expect(contexts).toEqual(["alpha:44:55"]);
  renderer.emit(press(grid.id, 1));
  expect([...grid.selectedIds()]).toEqual([]);
  renderer.emit({
    type: "context-press",
    id: grid.id,
    clientX: 12,
    clientY: 18,
    modifiers,
  });
  expect(emptyContexts).toEqual(["12:18"]);

  expect(grid.handleKey({ key: "ArrowRight" })).toBe(true);
  expect([...grid.selectedIds()]).toEqual(["alpha"]);
  expect(renderer.commands.at(-1)).toEqual({
    type: "scroll-into-view",
    id: alpha.id,
    block: "nearest",
  });
  const rect = (left: number, top: number) => ({
    type: "rect" as const,
    rect: { left, top, right: left + 60, bottom: top + 60, width: 60, height: 60 },
  });
  renderer.commandResults.push(rect(10, 10), rect(80, 10));
  expect(grid.handleKey({ key: "ArrowRight" })).toBe(true);
  expect([...grid.selectedIds()]).toEqual(["beta"]);
  expect(grid.handleKey({ key: "ArrowRight", shiftKey: true })).toBe(false);

  const drag = (phase: "start" | "move" | "end", clientX: number, deltaX: number) => ({
    type: "drag" as const,
    id: grid.id,
    phase,
    pointerId: 9,
    pointerType: "mouse" as const,
    startX: 72,
    startY: 4,
    clientX,
    clientY: 72,
    deltaX,
    deltaY: 68,
    stepX: deltaX,
    stepY: 68,
    bounds: { left: 0, top: 0, right: 220, bottom: 100, width: 220, height: 100 },
    modifiers,
  });
  renderer.emit(drag("start", 72, 0));
  expect(grid.childNodes).toHaveLength(4);
  const marqueeMeasurements = [
    {
      type: "rect" as const,
      rect: { left: 0, top: 0, right: 220, bottom: 100, width: 220, height: 100 },
    },
    rect(10, 10),
    rect(80, 10),
  ];
  renderer.commandResults.push(...marqueeMeasurements, ...marqueeMeasurements);
  renderer.emit(drag("move", 145, 73));
  renderer.emit(drag("end", 145, 73));
  expect([...grid.selectedIds()]).toEqual(["beta"]);
  expect(grid.childNodes).toHaveLength(3);

  expect(() => grid.tile(new Label("Duplicate"), { id: "alpha" })).toThrow(
    "duplicate icon grid id: alpha",
  );
  grid.clear();
  expect(alpha.lifecycle).toBe("disposed");
  expect(beta.lifecycle).toBe("disposed");
  expect(grid.childNodes).toEqual([]);
  grid.dispose();
});

test("retained Tree drag/drop reports branch and root targets through typed geometry", () => {
  const renderer = new RecordingRenderer();
  const moves: string[] = [];
  const tree = new Tree()
    .nodes([
      {
        id: "source",
        label: "Source",
        children: [{ id: "nested", label: "Nested", children: [] }],
      },
      { id: "destination", label: "Destination", children: [] },
    ])
    .expanded(["source"])
    .dnd()
    .onMove((source, target) => moves.push(`${source}->${target ?? "root"}`));
  tree.mount(renderer, "tree-dnd");
  const [sourceRow, , destinationRow] = tree.childNodes;
  const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
  const drag = (phase: "start" | "move" | "end", clientY: number, deltaY: number) => ({
    type: "drag" as const,
    id: sourceRow.id,
    phase,
    pointerId: 1,
    pointerType: "mouse" as const,
    startX: 20,
    startY: 10,
    clientX: 20,
    clientY,
    deltaX: 0,
    deltaY,
    stepX: 0,
    stepY: deltaY,
    bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
    modifiers,
  });
  const rect = (top: number, bottom: number) => ({
    type: "rect" as const,
    rect: { left: 0, top, right: 200, bottom, width: 200, height: bottom - top },
  });

  renderer.emit(drag("start", 10, 0));
  renderer.commandResults.push(rect(0, 120), rect(0, 20), rect(20, 40), rect(40, 60));
  renderer.emit(drag("move", 50, 40));
  expect(destinationRow.state.paint.outline).toMatchObject({ width: 1, offset: -1 });
  renderer.commandResults.push(rect(0, 120), rect(0, 20), rect(20, 40), rect(40, 60));
  renderer.emit(drag("end", 50, 40));
  expect(moves).toEqual(["source->destination"]);
  expect(destinationRow.state.paint.outline).toBeUndefined();

  renderer.emit(drag("start", 10, 0));
  renderer.commandResults.push(rect(0, 120), rect(0, 20), rect(20, 40));
  renderer.emit(drag("end", 30, 20));
  expect(moves).toEqual(["source->destination"]);

  renderer.emit(drag("start", 10, 0));
  renderer.commandResults.push(rect(0, 120), rect(0, 20), rect(20, 40), rect(40, 60));
  renderer.emit(drag("end", 80, 70));
  expect(moves).toEqual(["source->destination", "source->root"]);
  tree.dispose();
});

test("typed layout refinements and reactive multi-shadows cover service status chrome", () => {
  const enabled = signal(true);
  const dot = new Dot(8).bindShadows(
    computed(() =>
      enabled.get()
        ? [
            { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: accent(0.6) },
            { offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: accent(0.5) },
          ]
        : [],
    ),
  );
  const cell = new TableCell("value").sticky(2).vAlign("top").preWrap().wordBreak("break-word");
  const layout = new Box()
    .inlineFlex()
    .gaps(4, 16)
    .aspectRatio(1)
    .bindPointerEnabled(enabled)
    .children([dot, cell]);

  expect(layout.snapshot()).toMatchObject({
    state: {
      layout: { inline: true, rowGap: 4, columnGap: 16, aspectRatio: 1 },
      paint: { pointerEvents: "auto" },
    },
    children: [
      { state: { paint: { shadows: [{ blur: 6 }, { spread: 1 }] } } },
      {
        state: {
          layout: { stickyTop: 2, verticalAlign: "top" },
          paint: { typography: { preWrap: true, wordBreak: "break-word" } },
        },
      },
    ],
  });
  enabled.set(false);
  expect(layout.state.paint.pointerEvents).toBe("none");
  expect(dot.state.paint.shadows).toEqual([]);
  layout.dispose();
});

test("status dot owns its static and reactive ring and glow geometry", () => {
  const ringColor = signal(fg(0.15));
  const dot = new Dot(10).ring(fg(0.2)).bindRing(ringColor);

  expect(dot.state.paint.shadows).toMatchObject([
    { offsetX: 0, offsetY: 0, blur: 0, spread: 1, inset: true },
  ]);
  ringColor.set(accent(0.5));
  expect(dot.state.paint.shadows?.[0]?.color).toEqual(accent(0.5));

  dot.glow(accent(0.6), accent(0.4));
  expect(dot.state.paint.shadows).toMatchObject([
    { offsetX: 0, offsetY: 0, blur: 6, spread: 0 },
    { offsetX: 0, offsetY: 0, blur: 0, spread: 2 },
  ]);
  dot.dispose();
});

test("retained card-scene paint and interaction geometry stay typed", () => {
  const card = new Box("playing-card")
    .absolute()
    .left(14)
    .top(28)
    .z(900)
    .touchAction("none")
    .outline(accent(), 2, 1)
    .rotateY(90);

  expect(card.snapshot()).toMatchObject({
    state: {
      layout: {
        position: "absolute",
        left: { unit: "px", value: 14 },
        top: { unit: "px", value: 28 },
        zIndex: 900,
      },
      paint: {
        recipe: "playing-card",
        touchAction: "none",
        outline: { color: accent(), width: 2, offset: 1 },
        transform: { rotateYDegrees: 90 },
      },
    },
  });
});
