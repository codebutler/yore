// Spec Page app — the project's "About pc-ui v2" docs page, rendered as a real
// windowed app.
//
// SINGLE-MODULE BY DESIGN (same as widget-spec): the sandbox loader evaluates
// one compartment module, so the page composes inline.
//
// Pure pc-ui — no DOM (this dir is covered by the DOM-ban lint).
import { Window, VStack, HStack, Box, Label, Icon } from "pc-ui";
import type { ElementSpec, WidgetTree } from "pc-ui";

// A documentation section: an icon + heading, then its body content.
function Section(icon: string, title: string, ...body: WidgetTree[]): ElementSpec {
  return (
    <VStack
      gap={8}
      style={{ padding: "14px 16px", borderBottom: "1px solid rgb(var(--c-accent) / 0.2)" }}
    >
      <HStack gap={8} align="center">
        <Icon name={icon} size={18} color="rgb(var(--c-accent))" />
        <Label variant="heading" size="lg">{title}</Label>
      </HStack>
      {body}
    </VStack>
  );
}

// A body paragraph.
function P(text: string): ElementSpec {
  return (
    <Label size="md" style={{ lineHeight: "1.5", color: "rgb(var(--c-fg) / 0.85)" }}>
      {text}
    </Label>
  );
}

// A bulleted item: a leading dot glyph + label, for a short feature list.
function Bullet(text: string): ElementSpec {
  return (
    <HStack gap={8} align="baseline">
      <Box
        style={{
          width: "5px",
          height: "5px",
          borderRadius: "50%",
          background: "rgb(var(--c-accent))",
          flex: "0 0 auto",
          transform: "translateY(-2px)",
        }}
      />
      <Label size="md" style={{ lineHeight: "1.5" }}>{text}</Label>
    </HStack>
  );
}

export function App(): ElementSpec {
  return (
    <Window title="About pc-ui" singleton={true} width={460} height={520}>
      <VStack gap={0}>
        {/* Masthead. */}
        <VStack
          gap={6}
          style={{
            padding: "18px 16px",
            background: "rgb(var(--c-accent) / 0.08)",
            borderBottom: "1px solid rgb(var(--c-accent) / 0.25)",
          }}
        >
          <Label variant="heading" size="lg" style={{ fontSize: "22px" }}>pc-ui v2</Label>
          <Label variant="muted" size="sm">
            A declarative, sandbox-safe widget toolkit for the pc desktop.
          </Label>
        </VStack>

        {Section(
          "info-box",
          "What it is",
          P("pc-ui is the v2 application toolkit: apps describe their UI with declarative widgets and never touch the DOM. Every widget returns inert spec DATA — the host renderer is the sole DOM seam — so an app runs inside a SES compartment with the document fully sealed away."),
        )}

        {Section(
          "grid-2x2",
          "Foundation (Phase 1)",
          P("The primitives + foundation widgets that everything else composes from:"),
          Bullet("10 primitives: Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput."),
          Bullet("Layout: VStack, HStack, Grid."),
          Bullet("Content: Label (8 variants), Button (9 variants), Icon (SVG masks), Tooltip."),
          Bullet("The real Window: drag, resize, minimize/maximize/close, cluster/dock, lifecycle hooks."),
        )}

        {Section(
          "check",
          "Design rules",
          Bullet("Colors come from theme tokens — light/dark flips automatically."),
          Bullet("Cursors via var(--cursor-*); glyphs are SVG masks, never emoji."),
          Bullet("Variants are non-optional — the catalog ships the full matrix."),
          Bullet("Widgets are pure data; the renderer's realize() owns all DOM."),
        )}

        {Section(
          "search",
          "Explore",
          P("Open the Widget Spec app to see every foundation widget rendered across its variants, sizes, and states — the living catalog and visual-diff baseline."),
        )}
      </VStack>
    </Window>
  );
}
