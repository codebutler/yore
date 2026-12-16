import {
  assertInitialGlyphs,
  assertPaintedStatus,
  assertRevealedTile,
  assertVisibleAssets,
  nativeState,
  snapshotDimensions as dimensions,
} from "./native-state.mjs";

// Report every independent observation: a successful input cannot hide clipped
// status text, and a successful process exit cannot hide a failed key command.
/**
 * @param {string} app
 * @param {Record<string, unknown>} snapshots
 * @param {{total?:number,sets?:unknown[],pairs?:{setId:string,path:string}[]}} assets
 */
export function verifyNativeScenario(app, snapshots, assets) {
  const states = Object.fromEntries(
    Object.entries(snapshots).map(([name, snapshot]) => [name, nativeState(snapshot)]),
  );
  /** @type {{name:string,passed:boolean,status:string,missing?:string[],error?:string}[]} */
  const checks = [];
  /** @param {string} name @param {() => void} assertion @param {string[]} [required] */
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
  /** @param {unknown} condition @param {string} message */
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
      () => {
        require(states.edited?.field?.value ===
          "Accepted native input", "Field did not adopt actual text input");
      },
      ["edited"],
    );
    check(
      "native Apply click",
      () => {
        require(states.applied?.texts.includes(
          "Accepted native input",
        ), "Apply did not update result text");
      },
      ["applied"],
    );
    check(
      "decoder close",
      () => {
        require(states.closed?.mounted === false, "Toolkit window did not close");
      },
      ["closed"],
    );
  } else {
    check(
      "populated real corpus and painted status",
      () => {
        if (assets.total === undefined || !assets.sets || !assets.pairs)
          throw new Error("Missing Glyphs asset inventory");
        assertInitialGlyphs(states.initial, {
          total: assets.total,
          sets: assets.sets,
          pairs: assets.pairs,
        });
      },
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
            tile.path.startsWith("img/icons/yore/yoremoji/"),
          ), "Emoji source/codepoints missing");
        require(states.cursors?.tiles.some((tile) =>
          tile.path.startsWith("img/cursors/"),
        ), "Cursor source missing");
      },
      ["emoji", "cursors"],
    );
    const model = (assets.pairs ?? []).filter((pair) => pair.setId === "pixelarticons");
    const count = String(model.length);
    const matches = String(
      model.filter((pair) => pair.path.split("/").pop()?.includes("arrow")).length,
    );
    check(
      "decoder filter",
      () => {
        const filtered = states.filtered;
        require(filtered?.field?.value === "arrow" &&
          filtered.status.includes(`${matches} of ${count} icons match "arrow"`) &&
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
          states.empty.status.includes(`0 of ${count}`), "Empty filter failed");
        require(states.cleared?.field?.value === "" &&
          states.cleared.status.includes(`${count} icons`) &&
          states.cleared.tiles.length > 0, "Clear failed");
      },
      ["empty", "cleared"],
    );
    const home = states.home;
    const firstTop = home?.tiles[0]?.rect.top;
    const columns = home?.tiles.filter((tile) => tile.rect.top === firstTop).length;
    /** @type {[string,number | undefined][]} */
    const selectionSteps = [
      ["home", 0],
      ["right", 1],
      ["left", 0],
      ["down", columns],
      ["up", 0],
      ["end", model.length - 1],
    ];
    for (const [name, index] of selectionSteps) {
      check(
        `decoder ${name} selects and reveals model item`,
        () => {
          if (index === undefined) throw new Error("Missing grid column count");
          assertRevealedTile(states[name], model[index]?.path);
        },
        [name],
      );
    }
    check(
      "decoder wheel",
      () => {
        require((states.wheel?.grid?.scrollTop ?? 0) > 0 &&
          states.wheel.tiles.length > 0, "Wheel did not move/repopulate virtualized grid");
      },
      ["wheel"],
    );
    check(
      "native resize",
      () => {
        require(dimensions(states.resized?.geometry).width === 740 &&
          dimensions(states.resized?.geometry).height === 600 &&
          states.resized.tiles.length > 0, "Native resize lost geometry/content");
      },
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
          states.shown.status === states.resized?.status &&
          states.shown.lifecycleCommands.includes("show"), "Show lost selected state");
      },
      ["hidden", "shown", "resized"],
    );
    check(
      "resize back restores the decoder close target",
      () => {
        const initial = states.initial;
        const restored = states["restored-size"];
        require(dimensions(restored?.geometry).width === dimensions(initial?.geometry).width &&
          dimensions(restored?.geometry).height ===
            dimensions(initial?.geometry)
              .height, "Window was not restored to baseline dimensions before close");
        const restoredClose = restored?.close;
        const initialClose = initial?.close;
        require(restoredClose &&
          initialClose &&
          rectKeys.every(
            (key) => restoredClose[key] === initialClose[key],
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
        check(`${name} status text paints inside bar`, () => {
          assertPaintedStatus(state);
        });
      if (state.visible && state.tiles.length)
        check(`${name} visible assets have actual backing`, () => {
          assertVisibleAssets(state);
        });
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

/** @type {('left'|'top'|'width'|'height')[]} */
const rectKeys = ["left", "top", "width", "height"];
