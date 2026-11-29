import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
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

const source = process.env.KERNEL_SOURCE ?? process.cwd();
const kernelUrl = pathToFileURL(resolve(source, "sdk/gui/widget-kernel.ts")).href;
// Keep the measured calls direct: admitting the selected checkout once avoids
// putting reflection or adapters inside the benchmark's revision loop.
interface ProbeNode {
  readonly childNodes: readonly unknown[];
  append(child: ProbeNode): unknown;
  content(value: { text: string }): unknown;
  control(value: { checked: boolean }): unknown;
  mount(renderer: object, target: string): unknown;
}
function isProbeNode(value: unknown): value is ProbeNode {
  return (
    value !== null &&
    typeof value === "object" &&
    "childNodes" in value &&
    Array.isArray(value.childNodes) &&
    "append" in value &&
    typeof value.append === "function" &&
    "content" in value &&
    typeof value.content === "function" &&
    "control" in value &&
    typeof value.control === "function" &&
    "mount" in value &&
    typeof value.mount === "function"
  );
}
const kernel: unknown = await import(kernelUrl);
if (kernel === null || typeof kernel !== "object") throw new TypeError("Kernel module is absent");
const WidgetNode: unknown = Reflect.get(kernel, "WidgetNode");
const RecordingRenderer: unknown = Reflect.get(kernel, "RecordingRenderer");
if (typeof WidgetNode !== "function" || typeof RecordingRenderer !== "function")
  throw new TypeError("Kernel benchmark constructors are absent");
const makeNode = (kind: string) => {
  const node: unknown = Reflect.construct(WidgetNode, [kind]);
  if (!isProbeNode(node)) throw new TypeError("Kernel widget lacks benchmark revision methods");
  return node;
};

const root = makeNode("column");
const checks: ProbeNode[] = [];
for (let i = 0; i < 20; i++) {
  const check = makeNode("checkbox");
  checks.push(check);
  root.append(check);
}
for (let i = 0; i < 5_000; i++) root.append(makeNode("text"));

const renderer: unknown = Reflect.construct(RecordingRenderer, []);
if (renderer === null || typeof renderer !== "object")
  throw new TypeError("Kernel renderer is absent");
const projections: unknown = Reflect.get(renderer, "checkProjections");
if (!Array.isArray(projections))
  throw new TypeError("Kernel renderer has no check-projection trace");
const mounted = root.mount(renderer, "checks");
const check = requiredFixtureValue(checks[0], "Expected fixture value: checks[0]");
const ordinary = requiredFixtureValue(root.childNodes.at(-1), "Kernel ordinary child missing");
if (!isProbeNode(ordinary))
  throw new TypeError("Kernel ordinary child lacks benchmark revision methods");
const measure = (name: string, revise: (iteration: number) => void): void => {
  const started = performance.now();
  for (let i = 0; i < 200; i++) revise(i);
  console.log(
    JSON.stringify({
      name,
      ms: +(performance.now() - started).toFixed(2),
      projections: projections.length,
    }),
  );
};

measure("control ordinary state", (i) => ordinary.content({ text: String(i) }));
measure("check state 200 revisions", (i) => check.control({ checked: i % 2 === 0 }));
if (mounted === null || typeof mounted !== "object") throw new TypeError("Kernel mount is absent");
const dispose: unknown = Reflect.get(mounted, "dispose");
if (typeof dispose !== "function") throw new TypeError("Kernel mount has no disposer");
Reflect.apply(dispose, mounted, []);
