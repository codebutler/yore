// Exercise the existing reactive implementation; do not substitute another one.
import { signal, computed, effect } from "../../../sdk/std/signal.ts";

const count = signal(0);
const doubled = computed(() => count.get() * 2);
let seen = -1;
const dispose = effect(() => {
  seen = doubled.get();
});
count.set(21);
if (seen !== 42) throw new Error("Reactive update failed");
dispose();
count.set(22);
// A reactive callback can mutate captured seen; preserve this compiler control oracle.
// oxlint-disable-next-line typescript/no-unnecessary-condition
if (seen !== 42) throw new Error("Effect disposal failed");
console.log(seen);
