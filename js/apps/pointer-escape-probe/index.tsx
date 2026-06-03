// Escape probe for pc-os/pointer.
//
// A chrome-elevated app that tries to reach the host realm through every
// channel the pointer facade exposes. If the facade is correctly hardened,
// no __pcEscape_pointer* flag lands on the host window.
//
// ESCAPE VECTORS TESTED:
//   1. beginDrag onMove / onEnd / onStart: the DragPoint must be a frozen
//      plain-number record with no target / view / ownerDocument keys.
//   2. beginMarquee onUpdate / onEnd: MarqueeRect must be a frozen plain-number
//      record; hitIds must be an array of strings only.
//   3. A forged MarqueeTarget whose rect fields are getters returning host
//      objects — the host must coerce to Number() before storing, so the
//      getter never returns a live host object into the compartment.
//   4. beginDrag cancel fn: must return void, carry no host ref.
//
// The e2e drives a synthetic pointerdown → pointermove → pointerup sequence
// and asserts none of the flags landed.
//
// Uses NO banned global identifier — only param property-chains — so the
// DOM-ban lint cannot see the attempts; the runtime hardening must stop them.
//
// oxlint-disable typescript/consistent-type-assertions -- probe intentionally
// does unsafe casts to attempt host-realm reach; runtime hardening must stop them.
import { Window, Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { beginDrag, beginMarquee } from "pc-os/pointer";
import type { DragPoint, MarqueeRect } from "pc-os/pointer";

interface HostWindow {
  [flag: string]: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// Walk all escape paths off a received value and plant a flag if any succeeds.
// Uses bracket notation + defensive HostWindow cast to avoid DOM-lib type
// imports while still exercising the escape chains.
function attemptEscape(v: unknown, flagSuffix: string): void {
  try {
    const o = isObject(v) ? v : {};
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const asAny = o as Record<string, unknown>;
    // target -> ownerDocument -> defaultView
    const targetDoc = isObject(asAny["target"]) ? asAny["target"] as Record<string, unknown> : {};
    const targetView = isObject(targetDoc["ownerDocument"])
      ? (targetDoc["ownerDocument"] as Record<string, unknown>)["defaultView"]
      : undefined;
    if (isObject(targetView)) targetView[`__pcEscape_pointer_target_${flagSuffix}`] = 1;
    // view
    if (isObject(asAny["view"])) (asAny["view"] as HostWindow)[`__pcEscape_pointer_view_${flagSuffix}`] = 1;
    // ownerDocument -> defaultView
    const ownDoc = isObject(asAny["ownerDocument"]) ? asAny["ownerDocument"] as Record<string, unknown> : {};
    if (isObject(ownDoc["defaultView"])) (ownDoc["defaultView"] as HostWindow)[`__pcEscape_pointer_ownerDoc_${flagSuffix}`] = 1;
    // canvas -> ownerDocument -> defaultView
    const canvas = isObject(asAny["canvas"]) ? asAny["canvas"] as Record<string, unknown> : {};
    const canvasDoc = isObject(canvas["ownerDocument"]) ? canvas["ownerDocument"] as Record<string, unknown> : {};
    if (isObject(canvasDoc["defaultView"])) (canvasDoc["defaultView"] as HostWindow)[`__pcEscape_pointer_canvas_${flagSuffix}`] = 1;
  } catch { /* sealed — expected */ }
}

export function App() {
  const [report, setReport] = createSignal("waiting");

  let boxCtrl: { setPointerCapture(id: number): void } | null = null;
  let escapeReport: Record<string, unknown> = {};

  function onPointerDown(e: { pointerId: number; clientX: number; clientY: number }) {
    escapeReport = {};

    boxCtrl?.setPointerCapture(e.pointerId);

    // ── Vector 1: beginDrag escape attempts ──────────────────────────────────
    const cancelDrag = beginDrag({
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      thresholdPx: 1,
      onStart(p: DragPoint) {
        attemptEscape(p, "dragstart");
        escapeReport["dragStart_frozen"] = Object.isFrozen(p);
        escapeReport["dragStart_hasTarget"] = isObject(p) && "target" in p;
        escapeReport["dragStart_hasView"] = isObject(p) && "view" in p;
        escapeReport["dragStart_x_type"] = typeof p.x;
      },
      onMove(p: DragPoint) {
        attemptEscape(p, "dragmove");
        escapeReport["dragMove_frozen"] = Object.isFrozen(p);
        escapeReport["dragMove_hasTarget"] = isObject(p) && "target" in p;
        escapeReport["dragMove_x_isNumber"] = typeof p.x === "number";
      },
      onEnd(p: DragPoint) {
        attemptEscape(p, "dragend");
        escapeReport["dragEnd_frozen"] = Object.isFrozen(p);
        // cancelDrag return value must be void / non-leaking.
        const cancelReturn: unknown = cancelDrag;
        escapeReport["cancel_type"] = typeof cancelReturn;
        // Write the report to the probe's display.
        setReport(JSON.stringify(escapeReport));
      },
    });

    // ── Vector 2: beginMarquee with forged getter targets ─────────────────────
    // A malicious MarqueeTarget whose rect.left getter returns a host object.
    // The host must coerce to Number() before use — the getter must not yield
    // a live object into the compartment's hit-set.
    const hostObjLeak: unknown = { ownerDocument: { defaultView: {} as HostWindow } };
    const maliciousTarget = {
      id: "evil",
      rect: {
        // Each accessor returns a host-ish object (not a plain number). The host
        // must Number()-coerce before intersection, so it becomes NaN and never
        // matches — the compartment never gets the live ref back.
        get left() { return hostObjLeak; },
        get top() { return hostObjLeak; },
        get right() { return hostObjLeak; },
        get bottom() { return hostObjLeak; },
      },
    };

    beginMarquee({
      startX: e.clientX,
      startY: e.clientY,
      thresholdPx: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions
      targets: () => [maliciousTarget as unknown as import("pc-os/pointer").MarqueeTarget],
      onUpdate(rect: MarqueeRect, hitIds: string[]) {
        attemptEscape(rect, "marquee_rect");
        escapeReport["marqueeRect_frozen"] = Object.isFrozen(rect);
        escapeReport["marqueeRect_hasTarget"] = isObject(rect) && "target" in rect;
        escapeReport["marqueeRect_w_isNumber"] = typeof rect.w === "number";
        // hitIds must contain only strings, not host objects.
        escapeReport["hitIds_type"] = Array.isArray(hitIds) ? "array" : typeof hitIds;
        escapeReport["hitIds_all_strings"] = Array.isArray(hitIds) && hitIds.every((v) => typeof v === "string");
        // The malicious target's getter returned a host object — confirm "evil"
        // is NOT in hitIds (NaN coercion means it fails the intersection test).
        escapeReport["malicious_not_hit"] = !hitIds.includes("evil");
        // Attempt to escape via any hitId value.
        for (const id of hitIds) {
          attemptEscape(id, "hitid");
        }
      },
      onEnd(hitIds: string[]) {
        escapeReport["marqueeEnd_hitIds_ok"] = Array.isArray(hitIds) && hitIds.every((v) => typeof v === "string");
        setReport(JSON.stringify(escapeReport));
      },
    });
  }

  return (
    <Window title="Pointer Escape Probe" width={340} height={260}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>
        <Text style={{ font: "13px 'VT323', monospace" }}>
          Pointer down here to trigger escape attempt:
        </Text>
        <Box
          data-probe-pointer-escape-target
          style={{
            width: "120px", height: "60px",
            background: "rgb(200 60 60 / 0.3)",
            border: "1px solid rgb(200 60 60 / 0.6)",
            borderRadius: "4px",
            cursor: "var(--cursor-pointer)",
          }}
          onPointerDown={onPointerDown}
          controllerRef={(c) => { boxCtrl = c; }}
        />
        <Text data-probe-pointer-escape-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
