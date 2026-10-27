/**
 * Measure authored check revisions in a wide mounted widget root.
 *
 * Run five times for each checkout, pointing KERNEL_SOURCE at that checkout:
 *   KERNEL_SOURCE=/path/to/pc bun scripts/bench-check-order.ts
 * The script may live in either checkout; its dynamic import selects the code
 * being measured. The ordinary-state loop is the control.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Kernel from "../sdk/gui/widget-kernel.ts";

const source = process.env.KERNEL_SOURCE ?? process.cwd();
const kernelUrl = pathToFileURL(resolve(source, "sdk/gui/widget-kernel.ts")).href;
const { WidgetNode, RecordingRenderer } = (await import(kernelUrl)) as typeof Kernel;

const root = new WidgetNode("column");
const checks: InstanceType<typeof WidgetNode>[] = [];
for (let i = 0; i < 20; i++) {
  const check = new WidgetNode("checkbox");
  checks.push(check);
  root.append(check);
}
for (let i = 0; i < 5_000; i++) root.append(new WidgetNode("text"));

const renderer = new RecordingRenderer();
const mounted = root.mount(renderer, "checks");
const check = checks[0]!;
const ordinary = root.childNodes.at(-1)!;
const measure = (name: string, revise: (iteration: number) => void): void => {
  const started = performance.now();
  for (let i = 0; i < 200; i++) revise(i);
  console.log(
    JSON.stringify({
      name,
      ms: +(performance.now() - started).toFixed(2),
      projections: renderer.checkProjections.length,
    }),
  );
};

measure("control ordinary state", (i) => ordinary.content({ text: String(i) }));
measure("check state 200 revisions", (i) => check.control({ checked: i % 2 === 0 }));
mounted.dispose();
