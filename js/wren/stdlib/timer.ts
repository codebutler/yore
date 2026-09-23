// Timer — code that runs later, or again and again, as the Wren stdlib's
// `Timer` class, and the TimerHandle each timer is. The block stays in the
// VM (Callbacks_); the host owns the clock. Descriptor only (pure); the
// implementation is timer.host.ts, the prose docs/wren/desktop/timer.md.

import { defineClass, defineService, method, prop } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

export const TimerHandle = defineClass("TimerHandle", {
  description: "A timer Timer.every or Timer.after made: pause it, change its pace, or cancel it.",
  props: {
    interval: prop(t.num, "Its milliseconds. Setting it starts the wait again from now."),
    enabled: prop(t.bool, "false pauses it; true starts it again from now."),
  },
  methods: {
    cancel: method({}, t.void, "Stops it for good."),
  },
});

export const Timer = defineService("Timer", {
  description:
    "Runs a block later, or again and again: Timer.every(1000) { … }, Timer.after(500) { … }.",
  methods: {
    every: method(
      { ms: t.num, fn: t.fn({}) },
      t.handle(TimerHandle),
      "Runs fn every ms milliseconds (more than 0). A tick that comes while the last is still waiting to run is dropped.",
    ),
    after: method(
      { ms: t.num, fn: t.fn({}) },
      t.handle(TimerHandle),
      "Runs fn once, ms milliseconds from now (0 or more).",
    ),
  },
});
