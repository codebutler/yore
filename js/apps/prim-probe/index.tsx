// Playwright probe app for the 10 primitives. The Phase-0 renderer is one-shot
// (no fine-grained reactivity through specs yet — that lands with the reactive
// widget catalog), so the e2e can't observe a signal-driven re-render. Instead
// each native event's app handler records its projected value into a single
// readout Box by driving its BoxController: focus() makes "a handler fired"
// observable (shadowRoot.activeElement), and the app stashes the last projected
// value on that same captured controller's element is NOT allowed (no DOM) — so
// the handler instead focuses a per-event marker Box, and the e2e maps marker →
// event. Pure pc-ui; the DOM-ban lint covers this dir.
import {
  Box, Input, TextArea, Checkbox, Radio, Range, NativeSelect,
  type BoxController,
} from "pc-ui";

export function App() {
  // One focusable marker Box per event source; the handler focuses its marker,
  // and the e2e asserts shadowRoot.activeElement === that marker. The marker's
  // class encodes which event + (for value-bearing events) we additionally
  // assert the NATIVE element's value, which the browser owns.
  const markers: Record<string, BoxController | undefined> = {};
  // controllerRef setters take a param (arity ≥ 1) — Solid's h/jsx-runtime
  // converts ZERO-arity function props into reactive accessors (calling them at
  // render), so every handler must declare at least one param to pass through
  // verbatim. Real app handlers take (e)/(value), so this is the normal shape.
  const mark = (name: string) => (markers[name] = undefined, (c: BoxController) => { markers[name] = c; });
  const fire = (name: string) => (_v: unknown) => { markers[name]?.focus(); };

  return (
    <Box style={{ padding: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
      <Input class="probe-input" placeholder="type" onChange={fire("input")} />
      <Box class="marker-input" tabIndex={-1} controllerRef={mark("input")}>i</Box>

      <TextArea class="probe-textarea" onChange={fire("textarea")} />

      <Checkbox class="probe-checkbox" onChange={fire("checkbox")} />
      <Box class="marker-checkbox" tabIndex={-1} controllerRef={mark("checkbox")}>c</Box>

      <Radio class="probe-radio" name="g" value="a" onChange={fire("radio")} />
      <Box class="marker-radio" tabIndex={-1} controllerRef={mark("radio")}>r</Box>

      <Range class="probe-range" min={0} max={10} value={2} onChange={fire("range")} />
      <Box class="marker-range" tabIndex={-1} controllerRef={mark("range")}>g</Box>

      {/* Clamp-order probe: a range whose [min,max] is entirely ABOVE the
          default 0–100. If `value` were applied before min/max the browser
          would clamp 250→100 and never recover; the e2e asserts value===250. */}
      <Range class="probe-range-clamp" min={200} max={300} value={250} />

      <NativeSelect
        class="probe-select"
        value="a"
        options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]}
        onChange={fire("select")}
      />
      <Box class="marker-select" tabIndex={-1} controllerRef={mark("select")}>s</Box>

      <Box
        class="probe-capture"
        scrollbar="slim"
        controllerRef={mark("capture")}
        onPointerDown={(e: { pointerId: number }) => {
          // Focus the marker FIRST so the "onPointerDown fired + controllerRef
          // works" assertion is robust; setPointerCapture is exercised
          // best-effort (synthetic Playwright pointers don't always allow it,
          // and a throw must not skip the focus).
          markers["captured"]?.focus();
          try {
            markers["capture"]?.setPointerCapture(e.pointerId);
          } catch {
            /* synthetic-pointer capture not always permitted; real apps are fine */
          }
        }}
        onLostPointerCapture={(_e: unknown) => { markers["released"]?.focus(); }}
        style={{ width: "60px", height: "60px", overflow: "auto", background: "rgb(var(--c-accent) / 0.2)" }}
      >
        <Box style={{ width: "200px", height: "200px" }} />
      </Box>
      <Box class="marker-captured" tabIndex={-1} controllerRef={mark("captured")}>p</Box>
      <Box class="marker-released" tabIndex={-1} controllerRef={mark("released")}>u</Box>
    </Box>
  );
}
