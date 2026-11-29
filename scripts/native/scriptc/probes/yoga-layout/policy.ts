import { nativeYogaEngine } from "../../yoga/engine.ts";

function mustThrow(action: () => void, message: string): void {
  let caught = false;
  try {
    action();
  } catch (error) {
    caught = error instanceof Error && error.message === message;
  }
  if (!caught) throw new Error(`Missing policy refusal: ${message}`);
}
const { node, config } = nativeYogaEngine.create();
const other = nativeYogaEngine.create();
try {
  mustThrow(() => {
    config.dispose();
  }, "Dispose the Yoga node before its config");
  const mutationError = "Cannot mutate or re-enter Yoga during measurement";
  const state = { checked: false };
  node.setMeasureFunc(() => {
    mustThrow(() => {
      node.dispose();
    }, mutationError);
    mustThrow(() => {
      config.dispose();
    }, mutationError);
    mustThrow(() => {
      node.setWidth(5);
    }, mutationError);
    mustThrow(() => {
      node.setGap(0, 2);
    }, mutationError);
    mustThrow(() => {
      node.setMeasureFunc(null);
    }, mutationError);
    mustThrow(() => {
      other.node.calculateLayout(undefined, undefined);
    }, mutationError);
    mustThrow(() => {
      nativeYogaEngine.create();
    }, mutationError);
    state.checked = true;
    return { width: 31, height: 17 };
  });
  node.calculateLayout(undefined, undefined);
  if (!state.checked || node.getComputedWidth() !== 31 || node.getComputedHeight() !== 17)
    throw new Error("Measurement guard changed layout");
  console.log(
    "measurement-guards",
    state.checked,
    node.getComputedWidth(),
    node.getComputedHeight(),
  );
  node.setMeasureFunc(() => ({ width: 41, height: 19 }));
  node.markDirty();
  node.calculateLayout(undefined, undefined);
  console.log("guard-recovery", node.getComputedWidth(), node.getComputedHeight());
} finally {
  node.dispose();
  config.dispose();
  other.node.dispose();
  other.config.dispose();
}
node.dispose();
config.dispose();
mustThrow(() => {
  node.setWidth(3);
}, "Yoga node disposed");
console.log("ownership", "released");
