// The implementation contract is checked by the compiler. Each
// `@ts-expect-error` below FAILS `bun run typecheck` if inference stops
// catching that mistake, so the five mistake classes from the plan's proof of
// concept stay caught — plus the service-side ones VFS and Clipboard rely on.
//
// Never imported: this module exists to be compiled. It is not a *.test.ts
// because the root tsconfig excludes tests from the strict check.

import { defineClass, defineService, event, implement, method, prop, stub, t } from "./index.ts";

const Button = defineClass("Button", {
  description: "A button.",
  props: {
    name: prop(t.string, "The identifier code uses for this control.", { readOnly: true }),
    caption: prop(t.string, "The text on the button."),
    enabled: prop(t.bool, "Whether the control responds to the user."),
    backColor: prop(t.optional(t.string), "Background colour; null follows the theme."),
  },
  methods: {
    setFocus: method({}, t.void, "Gives the control the keyboard focus."),
    move: method(
      { left: t.num, top: t.num, width: t.optional(t.num), height: t.optional(t.num) },
      t.void,
      "Moves (and optionally resizes) the control.",
    ),
    describe: method({ prefix: t.string }, t.string, "A string for the test to check."),
  },
  events: {
    Click: event({}, "The button was clicked."),
    MouseDown: event({ button: t.int, x: t.num, y: t.num }, "A mouse button went down."),
  },
});

const okImpl = {
  props: {
    name: { get: () => "button1" },
    caption: { get: () => "OK", set: (_v: string) => {} },
    enabled: { get: () => true, set: (_v: boolean) => {} },
    backColor: { get: () => null, set: (_v: string | null) => {} },
  },
  methods: {
    setFocus: () => {},
    move: ({ left, top, width }: { left: number; top: number; width?: number | null }) => {
      void (left + top + (width ?? 0));
    },
    describe: ({ prefix }: { prefix: string }) => prefix + "!",
  },
  wire: (fire: {
    Click: (a: Record<string, never>) => void;
    MouseDown: (a: { button: number; x: number; y: number }) => void;
  }): undefined => {
    fire.Click({});
    fire.MouseDown({ button: 1, x: 2, y: 3 });
  },
};

implement(Button, okImpl);

implement(Button, {
  ...okImpl,
  // @ts-expect-error — `caption` is missing.
  props: {
    name: okImpl.props.name,
    enabled: okImpl.props.enabled,
    backColor: okImpl.props.backColor,
  },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `enabled.set` takes a boolean, not a string.
  props: { ...okImpl.props, enabled: { get: () => true, set: (_v: string) => {} } },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `describe` must return a string.
  methods: { ...okImpl.methods, describe: () => 42 },
});
implement(Button, {
  ...okImpl,
  wire: (fire) => {
    // @ts-expect-error — MouseDown needs its three numbers.
    fire.MouseDown({ button: 1 });
  },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `name` is read-only: an implementation may not offer a setter.
  props: { ...okImpl.props, name: { get: () => "x", set: (_v: string) => {} } },
});
// @ts-expect-error — a class with events must be wired (at once, or lazily per event).
implement(Button, { props: okImpl.props, methods: okImpl.methods });

const Files = defineService("Files", {
  description: "A service.",
  methods: {
    read: method({ path: t.path }, t.string, "Reads."),
    list: method({ path: t.path }, t.list(t.record({ name: t.string })), "Lists."),
    pick: method({ mode: t.enum(["open", "save"]) }, t.optional(t.path), "Picks."),
  },
});

implement(Files, {
  read: ({ path }) => Promise.resolve(path),
  list: ({ path }) => [{ name: path }],
  pick: ({ mode }) => (mode === "open" ? "/picked" : null),
});
implement(Files, {
  read: ({ path }) => Promise.resolve(path),
  // @ts-expect-error — a listed record needs its declared field.
  list: () => [{ title: "x" }],
  pick: () => null,
});
implement(Files, {
  read: ({ path }) => Promise.resolve(path),
  list: () => [],
  // @ts-expect-error — "print" is not one of the enum's options.
  pick: ({ mode }) => (mode === "print" ? null : null),
});
// @ts-expect-error — a full implementation needs every member; `stub` is the partial one.
implement(Files, { read: ({ path }) => Promise.resolve(path) });
stub(Files, { read: ({ path }) => Promise.resolve(path) });

// A VM member (a `wren` body) and a design-only prop have no host side, and
// a class whose events the VM delivers takes no `wire`.
const Node = defineClass("Node", {
  description: "A node.",
  listeners: "vm",
  props: {
    label: prop(t.text, "Its label."),
    tag: prop(t.any, "Kept in the VM.", { wren: { get: "return _tag", set: "_tag = value" } }),
    layout: prop(t.string, "Designer only.", { designOnly: true, design: { label: "Layout" } }),
  },
  methods: { hide: method({}, t.void, "Hides it, in Wren.", { wren: "_hidden = true" }) },
  events: { Click: event({}, "Clicked.") },
});
implement(Node, { props: { label: { get: () => "x", set: (_v: string) => {} } }, methods: {} });
implement(Node, {
  props: {
    label: { get: () => "x", set: (_v: string) => {} },
    // @ts-expect-error — `tag` is answered in the VM: the host has no side of it.
    tag: { get: () => null, set: () => {} },
  },
  methods: {},
});
