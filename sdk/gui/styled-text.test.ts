import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { describe, expect, test } from "bun:test";
import { Color } from "../std/color.ts";
import { badge, icon, markdown, plainText, run, Run, ICON_CHARACTER } from "./styled-text.ts";
import { resolveRun, toRun, formatRunValue } from "./internal/run-access.ts";
import { lowerStyledText, raiseStyledText } from "./internal/styled-text-state.ts";
import { Text } from "./internal/widgets/text.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { signal, computed } from "../std/signal.ts";

describe("Run", () => {
  test("a plain string lowers to text alone", () => {
    expect(lowerStyledText("hello")).toEqual({ text: "hello", styled: undefined });
    expect(lowerStyledText(["a", "b"])).toEqual({ text: "ab", styled: undefined });
  });

  test("runs compose into flat ranges", () => {
    const { text, styled } = lowerStyledText([
      "Saved ",
      run("report.txt").bold().underline(),
      " — ",
      run("3 warnings").color(Color.warning),
    ]);
    expect(text).toBe("Saved report.txt — 3 warnings");
    expect(styled?.ranges).toEqual([
      { start: 6, end: 16, format: { weight: "bold", underline: true } },
      { start: 19, end: 29, format: { foreground: { token: "warning", opacity: 1 } } },
    ]);
  });

  test("an inner run's setting wins over its parent's; the parent fills the rest", () => {
    const value = run("very ", run("important").underline().normal(), " note").bold();
    expect(resolveRun(value).segments).toEqual([
      { start: 0, end: 5, format: { weight: "bold" } },
      { start: 5, end: 14, format: { weight: "normal", underline: true } },
      { start: 14, end: 19, format: { weight: "bold" } },
    ]);
  });

  test("a later modifier on the same run replaces an earlier one", () => {
    const value = run("x").color(Color.danger).color(Color.accent);
    expect(lowerStyledText(value).styled?.ranges[0].format.foreground).toEqual({
      token: "accent",
      opacity: 1,
    });
  });

  test("runs are immutable", () => {
    const base = run("x");
    base.bold();
    expect(resolveRun(base).segments).toEqual([]);
  });

  test("adjacent pieces with the same style join", () => {
    const value = run(run("a").bold(), run("b").bold());
    expect(resolveRun(value).segments).toEqual([{ start: 0, end: 2, format: { weight: "bold" } }]);
  });

  test("theme colours stay tokens; adaptive colours stay pairs", () => {
    const { styled } = lowerStyledText(
      run("x").color(Color.adaptive("#000000", "#ffffff")).background(Color.accent, 0.1),
    );
    expect(styled?.ranges[0].format).toEqual({
      foreground: {
        light: { rgb: [0, 0, 0], opacity: 1 },
        dark: { rgb: [255, 255, 255], opacity: 1 },
      },
      background: { token: "accent", opacity: 0.1 },
    });
  });

  test("offsets count UTF-16 units, so astral characters keep ranges aligned", () => {
    const { text, styled } = lowerStyledText(["𝄞 ", run("clef").italic()]);
    expect(
      text.slice(
        requiredFixtureValue(
          styled,
          "offsets count UTF-16 units, so astral characters keep ranges aligned requires styled",
        ).ranges[0].start,
        requiredFixtureValue(
          styled,
          "offsets count UTF-16 units, so astral characters keep ranges aligned requires styled",
        ).ranges[0].end,
      ),
    ).toBe("clef");
  });

  test("relative size, baseline, font and opacity lower to range fields", () => {
    const { styled } = lowerStyledText(
      run("2").size(0.75).baseline("super").mono().opacity(0.5).strike().italic(),
    );
    expect(styled?.ranges[0].format).toEqual({
      italic: true,
      strike: true,
      scale: 0.75,
      family: "mono",
      opacity: 0.5,
      baseline: "super",
    });
    expect(() => run("x").size(0)).toThrow();
  });

  test("an icon occupies one U+FFFC and carries its name", () => {
    const { text, styled } = lowerStyledText([icon("warning"), " Low disk"]);
    expect(text).toBe(`${ICON_CHARACTER} Low disk`);
    expect(styled?.ranges).toEqual([{ start: 0, end: 1, format: {}, icon: "warning" }]);
    expect(plainText([icon("warning"), " Low disk"])).toBe(" Low disk");
    expect(String(run(icon("warning"), " x"))).toBe("[warning] x");
    expect(() => icon("⚠")).toThrow();
  });

  test("badge plainText is its label", () => {
    expect(plainText(["Take ", badge("shield-us", "30"), " west"])).toBe("Take 30 west");
    expect(plainText(badge("shield-us", "30"))).toBe("30");
    expect(String(run("Take ", badge("shield-us", "30")))).toBe("Take 30");
  });

  test("badge rejects a bad icon name", () => {
    expect(() => badge("⚠", "1")).toThrow();
    expect(() => badge("Shield", "1")).toThrow();
    expect(() => badge("shield-us", "")).toThrow();
  });

  test("a badge is one U+FFFC carrying its icon, label and spoken text", () => {
    const { text, styled } = lowerStyledText([
      badge("shield-interstate", "80", {
        spoken: "Interstate 80",
        labelColor: Color.hex("#ffffff"),
      }),
      " west",
    ]);
    expect(text).toBe(`${ICON_CHARACTER} west`);
    expect(styled?.ranges).toEqual([
      {
        start: 0,
        end: 1,
        format: {},
        icon: "shield-interstate",
        badge: {
          label: "80",
          spoken: "Interstate 80",
          labelColor: { rgb: [255, 255, 255], opacity: 1 },
        },
      },
    ]);
    // Spoken defaults to the label; a badge survives the round trip.
    const plain = requiredFixtureValue(
      lowerStyledText(badge("shield-us", "30")).styled,
      'expected lowerStyledText(badge("shield-us", "30")).styled',
    );
    expect(requiredFixtureValue(plain.ranges[0], "expected plain.ranges[0]").badge).toEqual({
      label: "30",
      spoken: "30",
    });
    expect(
      lowerStyledText(raiseStyledText(requiredFixtureValue(styled, "expected styled"))).styled,
    ).toEqual(styled);
  });

  test("a badge's and an icon's range format survive the round trip", () => {
    const { styled } = lowerStyledText([
      run(badge("shield-us", "30")).color(Color.hex("#336699")).bold().opacity(0.5),
      " and ",
      run(icon("warning-diamond")).color(Color.hex("#aa0000")),
    ]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(styled, "expected styled").ranges[0],
        'expected requiredFixtureValue(styled, "expected styled").ranges[0]',
      ).format,
    ).not.toEqual({});
    expect(
      requiredFixtureValue(
        requiredFixtureValue(styled, "expected styled").ranges.at(-1),
        'expected requiredFixtureValue(styled, "expected styled").ranges.at(-1)',
      ).format,
    ).not.toEqual({});
    expect(
      lowerStyledText(raiseStyledText(requiredFixtureValue(styled, "expected styled"))).styled,
    ).toEqual(styled);
  });

  test("links index into a shared table; hover styles ride the link", () => {
    const { styled } = lowerStyledText([
      "see ",
      run("problems", run(" now").bold()).link("wrench:problems").hover(run().underline()),
    ]);
    expect(styled?.links).toEqual([{ href: "wrench:problems", hover: { underline: true } }]);
    expect(styled?.ranges).toEqual([
      { start: 4, end: 12, format: {}, link: 0 },
      { start: 12, end: 16, format: { weight: "bold" }, link: 0 },
    ]);
    expect(() => run("x").hover(run().bold())).toThrow();
  });

  test("an inner link wins over an outer one", () => {
    const { styled } = lowerStyledText(run("a", run("b").link("x:inner")).link("x:outer"));
    expect(styled?.links.map((l) => l.href)).toEqual(["x:outer", "x:inner"]);
    expect(styled?.ranges.map((r) => [r.start, r.end, r.link])).toEqual([
      [0, 1, 0],
      [1, 2, 1],
    ]);
  });

  test("new Run is run()", () => {
    expect(lowerStyledText(new Run("a", run("b").bold()))).toEqual(
      lowerStyledText(run("a", run("b").bold())),
    );
  });

  test("toRun accepts a string, a run or a list", () => {
    expect(toRun("a").text).toBe("a");
    expect(toRun(["a", run("b")]).text).toBe("ab");
  });
});

describe("markdown", () => {
  const fg = { token: "foreground", opacity: 1 };
  const accent = { token: "accent", opacity: 1 };

  test("inline formatting becomes runs", () => {
    const { text, styled } = lowerStyledText(
      markdown("**Saved** `x` and *it* ~~was~~ [here](help://a)"),
    );
    expect(text).toBe("Saved x and it was here");
    expect(styled?.ranges).toEqual([
      { start: 0, end: 5, format: { weight: "bold", foreground: fg } },
      {
        start: 6,
        end: 7,
        format: {
          family: "code",
          chip: true,
          scale: 0.92,
          background: { token: "accent", opacity: 0.08 },
        },
      },
      { start: 12, end: 14, format: { italic: true } },
      { start: 15, end: 18, format: { strike: true } },
      { start: 19, end: 23, format: { foreground: accent, underline: true }, link: 0 },
    ]);
    expect(styled?.links).toEqual([{ href: "help://a" }]);
  });

  test("nested emphasis nests runs", () => {
    const { styled } = lowerStyledText(markdown("**bold *both***"));
    expect(styled?.ranges).toEqual([
      { start: 0, end: 5, format: { weight: "bold", foreground: fg } },
      { start: 5, end: 9, format: { weight: "bold", italic: true, foreground: fg } },
    ]);
  });

  test("a dotted underline is its own style", () => {
    const { styled } = lowerStyledText(run("x").underline("dotted"));
    expect(styled?.ranges[0].format).toEqual({ underline: true, underlineStyle: "dotted" });
  });

  test("entities marked escapes come back as characters", () => {
    expect(markdown('a < b & "c" `<x>`').text).toBe('a < b & "c" <x>');
  });

  test("paragraphs join with a line break; a plain string is never parsed", () => {
    expect(markdown("one\n\ntwo").text).toBe("one\ntwo");
    expect(lowerStyledText("**not bold**")).toEqual({ text: "**not bold**", styled: undefined });
  });
});

describe("Label", () => {
  test("parts compose into content state", () => {
    const label = new Text("Saved ", run("report.txt").bold());
    expect(widgetKernel(label).state.content.text).toBe("Saved report.txt");
    expect(widgetKernel(label).state.content.styledText?.ranges).toEqual([
      { start: 6, end: 16, format: { weight: "bold" } },
    ]);
  });

  test("a plain label keeps the plain path", () => {
    const label = new Text("Close");
    expect(widgetKernel(label).state.content.text).toBe("Close");
    expect(widgetKernel(label).state.content.styledText).toBeUndefined();
  });

  test("bindText follows a signal of runs", () => {
    const n = signal(3);
    const label = new Text().bindText(computed(() => [run(String(n.get())).bold(), " items left"]));
    expect(widgetKernel(label).state.content.text).toBe("3 items left");
    n.set(12);
    expect(widgetKernel(label).state.content.text).toBe("12 items left");
    expect(widgetKernel(label).state.content.styledText?.ranges[0]).toEqual({
      start: 0,
      end: 2,
      format: { weight: "bold" },
    });
    label.dispose();
  });

  test("a change to only a badge's label reaches the renderer", () => {
    const { environment, renderer } = recordingEnvironment();
    const n = signal("80");
    const label = new Text().bindText(computed(() => [badge("shield-us", n.get()), " west"]));
    environment.mount(label);
    renderer.batches.length = 0;
    n.set("90");
    label.flush();
    const content = renderer.batches
      .flat()
      .filter((p) => p.type === "content")
      .at(-1) as
      | { changes: { styledText?: { ranges: { badge?: { label: string } }[] } } }
      | undefined;
    expect(content?.changes.styledText?.ranges[0]?.badge?.label).toBe("90");
    label.dispose();
  });

  test("an unhandled link opens through the environment; onLink overrides", () => {
    const { environment, renderer, links } = recordingEnvironment();
    const label = new Text("see ", run("problems").link("wrench:problems"));
    environment.mount(label);
    renderer.emit({ type: "link", id: label.id, href: "wrench:problems" });
    expect(links).toEqual(["wrench:problems"]);

    const seen: string[] = [];
    const custom = new Text(run("x").link("x:1")).onLink((href) => seen.push(href));
    environment.mount(custom);
    renderer.emit({ type: "link", id: custom.id, href: "x:1" });
    expect(seen).toEqual(["x:1"]);
    expect(links).toEqual(["wrench:problems"]);
    environment.dispose();
  });

  test("a link event for an href the text does not carry is not opened", () => {
    const { environment, renderer, links } = recordingEnvironment();
    const label = new Text("plain");
    environment.mount(label);
    renderer.emit({ type: "link", id: label.id, href: "evil:thing" });
    expect(links).toEqual([]);
    environment.dispose();
  });
});

test("styled-text codecs retain numeric weight, oblique and explicit normal slant", () => {
  for (const fontStyle of ["normal", "italic", "oblique"] as const) {
    const state = {
      text: "abc",
      ranges: [{ start: 0, end: 3, format: { weight: 650, fontStyle } }],
      links: [],
    };
    const value = raiseStyledText(state);
    expect(lowerStyledText(value).styled).toEqual(state);
  }
});

test("imported run decorations do not erase inherited weight or slant", () => {
  const imported = raiseStyledText({
    text: "abc",
    ranges: [{ start: 0, end: 3, format: { underline: true } }],
    links: [],
  });
  expect(lowerStyledText(imported.bold().italic()).styled?.ranges[0].format).toEqual({
    weight: "bold",
    italic: true,
    underline: true,
  });
});

test("explicit child slants override parent slants across codec representations", () => {
  for (const italic of [false, true]) {
    const imported = raiseStyledText({
      text: "abc",
      ranges: [{ start: 0, end: 3, format: { italic } }],
      links: [],
    });
    const outer = formatRunValue(imported, { fontStyle: "oblique" });
    expect(lowerStyledText(outer).styled?.ranges[0].format).toEqual({ italic });
  }
  const imported = raiseStyledText({
    text: "abc",
    ranges: [{ start: 0, end: 3, format: { fontStyle: "normal" } }],
    links: [],
  });
  expect(lowerStyledText(imported.italic()).styled?.ranges[0].format).toEqual({
    italic: true,
    fontStyle: "normal",
  });
});
