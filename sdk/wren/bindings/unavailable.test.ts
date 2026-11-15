import { rejects } from "node:assert/strict";
import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { bindHost } from "./dispatch.ts";
import { ctor, defineClass, defineService, defineValue, event, method, prop } from "./define.ts";
import { t } from "./types.ts";

const Service = defineService("UnavailableService", {
  description: "A host capability that was not supplied.",
  methods: {
    read: method({}, t.string, "Read a value."),
    bytes: method({}, t.bytes, "Read bytes."),
  },
  props: { title: prop(t.string, "A settable title.") },
});
const Handle = defineClass("UnavailableHandle", {
  description: "An unavailable host handle.",
  constructors: { new: ctor({}, "Construct a handle.", { host: true }) },
  methods: { read: method({}, t.string, "Read a value.") },
  props: { title: prop(t.string, "A settable title.") },
  events: { Changed: event({}, "The handle changed.") },
});
const Value = defineValue("UnavailableValue", {
  description: "A value with unavailable host operations.",
  fields: { x: t.num },
  constructors: { new: ctor({ x: t.num }, "Construct a value.", { host: true }) },
  statics: { read: method({}, t.num, "Read a number.") },
  staticProps: { count: prop(t.num, "A host count.", { readOnly: true }) },
  methods: { next: method({}, t.num, "Read the next value.") },
  props: { doubled: prop(t.num, "Twice the value.", { readOnly: true }) },
});

test("descriptor-only refusals cover constructors, properties, values and handle members", async () => {
  const bindings = bindHost([], {
    unavailable: [Service, Handle, Value].map((desc) => ({ desc, reason: "is unavailable here" })),
  });
  try {
    for (const [desc, member, args] of [
      [Service, "read", {}],
      [Service, "title", {}],
      [Service, "title=", { value: "write" }],
      [Handle, "new", {}],
      [Handle, "read", { self: "missing" }],
      [Handle, "title", { self: "missing" }],
      [Handle, "title=", { self: "missing", value: "write" }],
      [Handle, "onChanged", { self: "missing", fn: 1 }],
      [Value, "new", { x: 1 }],
      [Value, "read", {}],
      [Value, "count", {}],
      [Value, "next", { self: { x: 1 } }],
      [Value, "doubled", { self: { x: 1 } }],
    ] as const) {
      const invoke = bindings.methods[`${desc.wire}.${member}`];
      expect(invoke, `${desc.name}.${member}`).toBeDefined();
      let error: unknown;
      try {
        await strictFixture(invoke, "expected invoke")(JSON.stringify(args));
      } catch (caught) {
        error = caught;
      }
      expect(String(error)).toContain(`${desc.name}.${member} is unavailable here`);
    }
    await rejects(
      Promise.resolve().then(() =>
        strictFixture(
          bindings.binMethods[`${Service.wire}.bytes`],
          "expected bindings.binMethods[`${Service.wire}.bytes`]",
        )(new TextEncoder().encode("{}")),
      ),
      /UnavailableService.bytes is unavailable here/,
    );
  } finally {
    bindings.dispose();
  }
});
