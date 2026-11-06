import {
  assertInitialGlyphs,
  assertPaintedStatus,
  assertRevealedTile,
  assertVisibleAssets,
  nativeState,
} from "./native-state.mjs";

// Report every independent observation: a successful input cannot hide clipped
// status text, and a successful process exit cannot hide a failed key command.
export function verifyNativeScenario(app, snapshots, assets) {
  const states = Object.fromEntries(
    Object.entries(snapshots).map(([name, snapshot]) => [name, nativeState(snapshot)]),
  );
  const checks = [];
  function check(name, assertion, required = []) {
    const missing = required.filter((checkpoint) => !states[checkpoint]);
    if (missing.length) {
      checks.push({ name, passed: false, status: "not-executed", missing });
      return;
    }
    try {
      assertion();
      checks.push({ name, passed: true, status: "passed" });
    } catch (error) {
      checks.push({ name, passed: false, status: "failed", error: String(error) });
    }
  }
  const require = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  check(
    "runtime/input labels",
    () => {
      require(Object.values(states).every(
        (state) =>
          state.runtime === "bun-native-reference" && state.inputSource === "synthetic-sdl-decoder",
      ), "Reference inputs must be labelled synthetic SDL decoder");
    },
    ["initial"],
  );
  if (app === "toolkit") {
    check(
      "native text input",
      () =>
        require(states.edited?.field?.value ===
          "Accepted native input", "Field did not adopt actual text input"),
      ["edited"],
    );
    check(
      "native Apply click",
      () =>
        require(states.applied?.texts.includes(
          "Accepted native input",
        ), "Apply did not update result text"),
      ["applied"],
    );
    check(
      "decoder close",
      () => require(states.closed?.mounted === false, "Toolkit window did not close"),
      ["closed"],
    );
  } else {
    check(
      "populated real corpus and painted status",
      () => assertInitialGlyphs(states.initial, assets),
      ["initial"],
    );
    check(
      "attribution selection and deselection",
      () => {
        require(states.attribution?.status.includes("CC BY 3.0") &&
          states.attribution.tiles.some(
            (tile) => tile.selected,
          ), "Real Noun Project selection/credit missing");
        require(states.deselected?.tiles.every(
          (tile) => !tile.selected,
        ), "Tile click did not deselect");
      },
      ["attribution", "deselected"],
    );
    check(
      "real color sets",
      () => {
        require(states.emoji?.status.includes("U+") &&
          states.emoji.tiles.some((tile) =>
            tile.path.startsWith("img/icons/dotto/"),
          ), "Emoji source/codepoints missing");
        require(states.cursors?.tiles.some((tile) =>
          tile.path.startsWith("img/cursors/"),
        ), "Cursor source missing");
      },
      ["emoji", "cursors"],
    );
    check(
      "decoder filter",
      () => {
        const filtered = states.filtered;
        require(filtered?.field?.value === "arrow" &&
          filtered.status.includes('44 of 877 icons match "arrow"') &&
          filtered.tiles.length > 0 &&
          filtered.tiles.every((tile) =>
            tile.path.includes("arrow"),
          ), "Filter count/tiles disagree");
      },
      ["filtered"],
    );
    check(
      "decoder empty filter and clear",
      () => {
        require(states.empty?.tiles.length === 0 &&
          states.empty.status.includes("0 of 877"), "Empty filter failed");
        require(states.cleared?.field?.value === "" &&
          states.cleared.status.includes("877 icons") &&
          states.cleared.tiles.length > 0, "Clear failed");
      },
      ["empty", "cleared"],
    );
    const model = assets.pairs.filter((pair) => pair.setId === "pixelarticons");
    const home = states.home;
    const firstTop = home?.tiles[0]?.rect.top;
    const columns = home?.tiles.filter((tile) => tile.rect.top === firstTop).length;
    for (const [name, index] of [
      ["home", 0],
      ["right", 1],
      ["left", 0],
      ["down", columns],
      ["up", 0],
      ["end", model.length - 1],
    ]) {
      check(
        `decoder ${name} selects and reveals model item`,
        () => assertRevealedTile(states[name], model[index]?.path),
        [name],
      );
    }
    check(
      "decoder wheel",
      () =>
        require(states.wheel?.grid?.scrollTop > 0 &&
          states.wheel.tiles.length > 0, "Wheel did not move/repopulate virtualized grid"),
      ["wheel"],
    );
    check(
      "native resize",
      () =>
        require(states.resized?.geometry.geometry.width === 740 &&
          states.resized.geometry.geometry.height === 600 &&
          states.resized.tiles.length > 0, "Native resize lost geometry/content"),
      ["resized"],
    );
    check(
      "explicit same-instance park/unpark",
      () => {
        require(states.hidden?.visible === false &&
          states.hidden.tiles.length === 0 &&
          states.hidden.lifecycleCommands.includes("hide"), "Hide did not release realized tiles");
        require(states.shown?.visible === true &&
          states.shown.tiles.length > 0 &&
          states.shown.status === states.resized.status &&
          states.shown.lifecycleCommands.includes("show"), "Show lost selected state");
      },
      ["hidden", "shown", "resized"],
    );
    check(
      "resize back restores the decoder close target",
      () => {
        const initial = states.initial;
        const restored = states["restored-size"];
        require(restored.geometry.geometry.width === initial.geometry.geometry.width &&
          restored.geometry.geometry.height ===
            initial.geometry.geometry
              .height, "Window was not restored to baseline dimensions before close");
        require(restored.close &&
          initial.close &&
          ["left", "top", "width", "height"].every(
            (key) => restored.close[key] === initial.close[key],
          ), "Restored close geometry differs from the decoder click target");
      },
      ["initial", "restored-size"],
    );
    check(
      "decoder close and explicit dispose",
      () => {
        require(states.closed?.mounted === false &&
          !states.closed.lifecycleCommands.includes(
            "dispose",
          ), "Decoder close did not remove window before direct disposal");
        require(states.disposed?.mounted === false &&
          states.disposed.lifecycleCommands.includes("dispose"), "Explicit app disposal missing");
      },
      ["closed", "disposed"],
    );
    for (const [name, state] of Object.entries(states)) {
      if (state.visible && state.status)
        check(`${name} status text paints inside bar`, () => assertPaintedStatus(state));
      if (state.visible && state.tiles.length)
        check(`${name} visible assets have actual backing`, () => assertVisibleAssets(state));
    }
  }
  return {
    schema: 1,
    runtime: "bun-native-reference",
    app,
    passed: checks.every((check) => check.passed),
    checks,
  };
}
