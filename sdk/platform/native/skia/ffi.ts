import { richCssColor } from "../../renderer/rich-css-color.ts";
import type { FileDragEntry } from "../../renderer/file-transfer-contract.ts";
import type { SkiaEffectMeshBackend } from "../../renderer/skia-effect-mesh.ts";
import { ParagraphLayoutQueue } from "../../renderer/paragraph-layout-queue.ts";
import { isAcquireGeometryFailure, isPresentGeometryFailure } from "./geometry-failure.ts";
import { currentSkiaFrameStart, noteSkiaGpuTime } from "../../renderer/skia-performance.ts";
// All owners share the native library's four outstanding paragraph-job slots.
const paragraphLayouts = new ParagraphLayoutQueue(4);
// Browser typechecking intentionally omits Bun ambient declarations, like the
// existing native SQLite leaf. This private boundary describes only the actual
// bun:ffi dlopen surface used here.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import type * as API from "../../renderer/skia-api.ts";
import type {
  SkiaDesktopGeometry,
  SkiaDesktopAcquiredFrame,
} from "../../renderer/skia-desktop-environment.ts";
import { FULL_DAMAGE, type OutputDamage } from "../../renderer/output-damage.ts";
const {
  dlopen: runtimeDlopen,
  JSCallback: RuntimeCallback,
  toArrayBuffer: runtimeArrayBuffer,
} = runtimeFFI;

// Descriptors mirror the C ABI. Buffers are passed twice so Bun samples each
// view's address and length together; native code never retains a JS pointer.
const symbols = {
  ys_canvas_quick_reject: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_paint_blend: { args: ["u32", "i32"], returns: "i32" },
  ys_canvas_paint: { args: ["u32", "u32"], returns: "i32" },
  ys_canvas_arc: {
    args: ["u32", "buffer", "buffer_length", "f32", "f32", "i32", "u32"],
    returns: "i32",
  },
  ys_canvas_points: { args: ["u32", "i32", "buffer", "buffer_length", "u32"], returns: "i32" },
  ys_canvas_restore_count: { args: ["u32", "i32"], returns: "i32" },
  ys_path_conic: { args: ["u32", "f32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_path_tangent: { args: ["u32", "f32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_path_add_rect: { args: ["u32", "buffer", "buffer_length", "i32"], returns: "i32" },
  ys_path_add_circle: { args: ["u32", "f32", "f32", "f32"], returns: "i32" },
  ys_path_add_verbs: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_path_op: { args: ["u32", "u32", "i32"], returns: "u32" },
  ys_corner: { args: ["f32"], returns: "u32" },
  ys_filter_shadow_only: {
    args: ["f32", "f32", "f32", "f32", "buffer", "buffer_length", "u32"],
    returns: "u32",
  },
  ys_gradient_conical: {
    args: ["buffer", "buffer_length", "buffer", "buffer_length", "buffer", "buffer_length", "i32"],
    returns: "u32",
  },

  ys_builder_async_prepare: { args: ["u32"], returns: "i32" },
  ys_builder_layout_job: { args: ["u32", "f32", "i32"], returns: "u32" },
  ys_paragraph_job_ready: { args: ["u32"], returns: "i32" },
  ys_paragraph_job_take: { args: ["u32"], returns: "u32" },
  ys_effect_program: { args: ["cstring", "cstring"], returns: "u32" },
  ys_effect_buffer: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
  ys_effect_draw: {
    args: ["u32", "u32", "u32", "buffer", "buffer_length", "u32", "u32", "i32"],
    returns: "i32",
  },
  ys_canvas_surface: { args: ["u32", "i32", "i32", "i32"], returns: "u32" },
  ys_path_quad: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_path_cubic: { args: ["u32", "f32", "f32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_path_arc: { args: ["u32", "buffer", "buffer_length", "f32", "f32", "i32"], returns: "i32" },
  ys_gradient_sweep: {
    args: [
      "f32",
      "f32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "i32",
      "buffer",
      "buffer_length",
      "i32",
      "f32",
      "f32",
    ],
    returns: "u32",
  },
  ys_error: { args: [], returns: "cstring" },
  ys_version: { args: [], returns: "u32" },
  ys_live: { args: [], returns: "u32" },
  ys_recorder_create: { args: [], returns: "u32" },
  ys_recorder_begin: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
  ys_recorder_finish: { args: ["u32"], returns: "u32" },
  ys_picture_bytes: { args: ["u32"], returns: "f64" },
  ys_canvas_picture: { args: ["u32", "u32"], returns: "i32" },
  ys_canvas_matrix: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_release: { args: ["u32"], returns: "i32" },
  ys_surface_raster: { args: ["i32", "i32"], returns: "u32" },
  ys_surface_gpu: { args: ["u32", "i32", "i32"], returns: "u32" },
  ys_surface_canvas: { args: ["u32"], returns: "u32" },
  ys_surface_snapshot: { args: ["u32"], returns: "u32" },
  ys_pixels_write: {
    args: ["u32", "buffer", "buffer_length", "i32", "i32", "u64_fast"],
    returns: "i32",
  },
  ys_pixels_read: {
    args: ["u32", "buffer", "buffer_length", "i32", "i32", "u64_fast"],
    returns: "i32",
  },
  ys_paint_create: { args: [], returns: "u32" },
  ys_paint_alpha: { args: ["u32", "f32"], returns: "i32" },
  ys_paint_color: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_clear: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_circle: { args: ["u32", "f32", "f32", "f32", "u32"], returns: "i32" },
  ys_canvas_image: { args: ["u32", "u32", "f32", "f32"], returns: "i32" },
  ys_builder_text: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_builder_build: { args: ["u32"], returns: "u32" },
  ys_paragraph_layout: { args: ["u32", "f32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_paint: { args: ["u32", "u32", "f32", "f32"], returns: "i32" },
  ys_surface_width: { args: ["u32"], returns: "f64" },
  ys_surface_height: { args: ["u32"], returns: "f64" },
  ys_surface_flush: { args: ["u32"], returns: "i32" },
  ys_canvas_read: {
    args: ["u32", "i32", "i32", "i32", "i32", "buffer", "buffer_length", "i32"],
    returns: "i32",
  },
  ys_canvas_write: {
    args: ["u32", "i32", "i32", "i32", "i32", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_paint_get_color: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_paint_antialias: { args: ["u32", "i32"], returns: "i32" },
  ys_paint_style: { args: ["u32", "i32"], returns: "i32" },
  ys_paint_stroke_width: { args: ["u32", "f32"], returns: "i32" },
  ys_paint_stroke_miter: { args: ["u32", "f32"], returns: "i32" },
  ys_paint_cap: { args: ["u32", "i32"], returns: "i32" },
  ys_paint_join: { args: ["u32", "i32"], returns: "i32" },
  ys_paint_shader: { args: ["u32", "u32"], returns: "i32" },
  ys_paint_color_filter: { args: ["u32", "u32"], returns: "i32" },
  ys_paint_image_filter: { args: ["u32", "u32"], returns: "i32" },
  ys_paint_mask_filter: { args: ["u32", "u32"], returns: "i32" },
  ys_paint_path_effect: { args: ["u32", "u32"], returns: "i32" },
  ys_canvas_save: { args: ["u32"], returns: "i32" },
  ys_canvas_restore: { args: ["u32"], returns: "i32" },
  ys_canvas_save_layer: {
    args: ["u32", "u32", "buffer", "buffer_length", "u32", "u32", "i32"],
    returns: "i32",
  },
  ys_canvas_translate: { args: ["u32", "f32", "f32"], returns: "i32" },
  ys_canvas_scale: { args: ["u32", "f32", "f32"], returns: "i32" },
  ys_canvas_rotate: { args: ["u32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_concat: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_canvas_rect: { args: ["u32", "buffer", "buffer_length", "u32"], returns: "i32" },
  ys_canvas_oval: { args: ["u32", "buffer", "buffer_length", "u32"], returns: "i32" },
  ys_canvas_rrect: { args: ["u32", "buffer", "buffer_length", "u32"], returns: "i32" },
  ys_canvas_drrect: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length", "u32"],
    returns: "i32",
  },
  ys_canvas_line: { args: ["u32", "f32", "f32", "f32", "f32", "u32"], returns: "i32" },
  ys_canvas_path: { args: ["u32", "u32", "u32"], returns: "i32" },
  ys_clip_rect: { args: ["u32", "buffer", "buffer_length", "i32", "i32"], returns: "i32" },
  ys_clip_rrect: { args: ["u32", "buffer", "buffer_length", "i32", "i32"], returns: "i32" },
  ys_clip_path: { args: ["u32", "u32", "i32", "i32"], returns: "i32" },
  ys_path_svg: { args: ["cstring"], returns: "u32" },
  ys_path_fill: { args: ["u32", "i32"], returns: "i32" },
  ys_path_builder: { args: [], returns: "u32" },
  ys_path_move: { args: ["u32", "f32", "f32"], returns: "i32" },
  ys_path_line: { args: ["u32", "f32", "f32"], returns: "i32" },
  ys_path_close: { args: ["u32"], returns: "i32" },
  ys_path_detach: { args: ["u32"], returns: "u32" },
  ys_filter_luma: { args: [], returns: "u32" },
  ys_filter_matrix: { args: ["buffer", "buffer_length"], returns: "u32" },
  ys_filter_blend: { args: ["buffer", "buffer_length", "i32"], returns: "u32" },
  ys_filter_compose: { args: ["u32", "u32"], returns: "u32" },
  ys_filter_shadow: {
    args: ["f32", "f32", "f32", "f32", "buffer", "buffer_length", "u32"],
    returns: "u32",
  },
  ys_filter_blur: { args: ["f32", "f32", "i32", "u32"], returns: "u32" },
  ys_mask_blur: { args: ["i32", "f32", "i32"], returns: "u32" },
  ys_dash: { args: ["buffer", "buffer_length", "f32"], returns: "u32" },
  ys_gradient_linear: {
    args: [
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "i32",
      "buffer",
      "buffer_length",
      "i32",
    ],
    returns: "u32",
  },
  ys_gradient_radial: {
    args: [
      "f32",
      "f32",
      "f32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "i32",
      "buffer",
      "buffer_length",
      "i32",
    ],
    returns: "u32",
  },
  ys_image_decode: { args: ["buffer", "buffer_length"], returns: "u32" },
  ys_image_pixels: { args: ["i32", "i32", "buffer", "buffer_length", "u64_fast"], returns: "u32" },
  ys_image_width: { args: ["u32"], returns: "f64" },
  ys_image_height: { args: ["u32"], returns: "f64" },
  ys_image_png: { args: ["u32"], returns: "u32" },
  ys_image_jpeg: { args: ["u32", "i32"], returns: "u32" },
  ys_bytes_size: { args: ["u32"], returns: "f64" },
  ys_bytes_copy: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_image_shader: {
    args: ["u32", "i32", "i32", "i32", "i32", "buffer", "buffer_length"],
    returns: "u32",
  },
  ys_canvas_draw_image: { args: ["u32", "u32", "f32", "f32", "u32"], returns: "i32" },
  ys_canvas_image_rect: {
    args: ["u32", "u32", "buffer", "buffer_length", "buffer", "buffer_length", "i32", "i32", "u32"],
    returns: "i32",
  },
  ys_text_style: {
    args: ["buffer", "buffer_length", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "u32",
  },
  ys_color_named: { args: ["cstring", "buffer", "buffer_length"], returns: "i32" },
  ys_svg_make: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
  ys_svg_size: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_svg_render: { args: ["u32", "u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_font_metrics: {
    args: ["u32", "cstring", "f64", "f64", "f64", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_fonts_create: { args: [], returns: "u32" },
  ys_fonts_create_system: { args: [], returns: "u32" },
  ys_fonts_register: { args: ["u32", "buffer", "buffer_length", "cstring"], returns: "i32" },
  ys_fonts_register_system: { args: ["u32", "cstring", "cstring"], returns: "i32" },
  ys_fonts_count: { args: ["u32"], returns: "i32" },
  ys_builder_create: {
    args: [
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "u32",
  },
  ys_builder_push: { args: ["u32", "u32"], returns: "i32" },
  ys_builder_push_paint: { args: ["u32", "u32", "u32", "u32"], returns: "i32" },
  ys_builder_pop: { args: ["u32"], returns: "i32" },
  ys_builder_placeholder: { args: ["u32", "f32", "f32", "i32", "i32", "f32"], returns: "i32" },
  ys_paragraph_lines: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_metrics: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_missing: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_glyph: { args: ["u32", "f32", "f32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_glyph_info: {
    args: ["u32", "f32", "f32", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_paragraph_rects: {
    args: ["u32", "i32", "u32", "u32", "i32", "i32", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_surface_snapshot_rect: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
  ys_host_create: { args: ["i32", "i32", "i32", "i32"], returns: "u32" },
  ys_host_test: {
    args: ["u32", "i32", "i32", "i32", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_poll: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_gpu_frames: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_gpu_time_replay: {
    args: ["buffer", "buffer_length", "u32", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_event: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_resize: { args: ["u32", "i32", "i32"], returns: "i32" },
  ys_host_text_accessibility: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_accessibility_tree: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_accessibility_frames: { args: ["u32", "ptr"], returns: "i32" },
  ys_host_text_geometry: { args: ["u32", "ptr"], returns: "i32" },
  ys_host_text_input_active: { args: ["u32"], returns: "i32" },
  ys_host_text_input: { args: ["u32", "i32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_capture: { args: ["u32", "i32"], returns: "i32" },
  ys_host_relative_mouse: { args: ["u32", "i32"], returns: "i32" },
  ys_host_window_info: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_clipboard_read: { args: ["u32"], returns: "u32" },
  ys_host_clipboard_write: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_clipboard_read_png: { args: ["u32"], returns: "u32" },
  ys_host_clipboard_write_png: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_clipboard_read_html: { args: ["u32"], returns: "u32" },
  ys_host_clipboard_write_rich: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_file_export: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_files_export: {
    args: ["u32", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_host_file_export_pending: { args: ["u32"], returns: "i32" },
  ys_host_print_pdf: {
    args: [
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "i32",
    ],
    returns: "i32",
  },
  ys_host_print_status: { args: ["u32"], returns: "i32" },
  ys_host_close: { args: ["u32"], returns: "i32" },
  ys_frame_acquire: { args: ["u32", "u32", "buffer", "buffer_length"], returns: "u32" },
  ys_frame_present: { args: ["u32", "buffer", "buffer_length", "i32"], returns: "i32" },
} as const;
type Argument<T> = T extends "buffer" | "buffer_length"
  ? ArrayBufferView
  : T extends "cstring"
    ? string
    : T extends "ptr"
      ? number | null
      : number;
type Arguments<T extends readonly string[]> = { -readonly [K in keyof T]: Argument<T[K]> };
type NativeSymbols = {
  [K in keyof typeof symbols]: (
    ...args: Arguments<(typeof symbols)[K]["args"]>
  ) => (typeof symbols)[K]["returns"] extends "cstring" ? string : number;
};
const dlopen: (path: string, descriptors: typeof symbols) => { symbols: NativeSymbols } =
  runtimeDlopen;
function openLibrary(path: string) {
  return dlopen(path, symbols);
}
function requiredNumberAt(values: ArrayLike<number>, index: number, label: string): number {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${index} is out of range`);
  return value;
}
type Float4 = [number, number, number, number];
function floats4(values: ArrayLike<number>): Float4 {
  const result = floats(values, 4);
  return [
    requiredNumberAt(result, 0, "Skia color"),
    requiredNumberAt(result, 1, "Skia color"),
    requiredNumberAt(result, 2, "Skia color"),
    requiredNumberAt(result, 3, "Skia color"),
  ];
}
const libraries = new Map<string, ReturnType<typeof openLibrary>>();

const identity = Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
const empty = new Uint8Array();
const emptyFloats = new Float32Array();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const enumeration = (value: number): API.SkiaEnum => Object.freeze({ value });
function floats(values: ArrayLike<number>, length?: number): Float32Array {
  if (length !== undefined && values.length !== length)
    throw new Error("Invalid Skia value length");
  const result = values instanceof Float32Array ? values : Float32Array.from(values);
  if (!result.every(Number.isFinite)) throw new Error("Nonfinite Skia value");
  return result;
}
function byteView(bytes: ArrayBuffer | Uint8Array | Uint8ClampedArray | number[]): Uint8Array {
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes))
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint8Array.from(bytes);
}
function colors(values: API.InputFlexibleColorArray): Float32Array {
  if (values instanceof Float32Array) return floats(values);
  if (values instanceof Uint32Array)
    return Float32Array.from(
      Array.from(values).flatMap((c) => [
        ((c >>> 16) & 255) / 255,
        ((c >>> 8) & 255) / 255,
        (c & 255) / 255,
        (c >>> 24) / 255,
      ]),
    );
  return Float32Array.from(values.flatMap((c) => Array.from(c)));
}
function familyBytes(names: string[] = []): Uint8Array {
  if (names.some((name) => name.includes("\0"))) throw new Error("Font family contains NUL");
  return encoder.encode(names.map((name) => name + "\0").join(""));
}
export interface NativeSkiaStatus {
  geometry: SkiaDesktopGeometry;
  revision: number;
  submitted: number;
  completed: number;
  inFlight: number;
  presentedAt: number;
  presentedFrame: number;
  nativeNow: number;
  dark: boolean;
  reducedMotion: boolean;
  hidden: boolean;
  focused: boolean;
  /** Commit to GPUEndTime of the last completed present command buffer, ms.
   * Includes Skia's queued work and present pacing: a latency, not a cost. */
  gpuLatencyMs?: number;
  /** The last measured frame's GPU window, ms (`NativeGpuFrameTiming.frameMs`);
   * 0 before any frame was measured, and always 0 unless the host was made
   * with `YORE_SKIA_GPU_TIME=1` (the native GPU-time instrument is opt-in). */
  gpuFrameMs?: number;
  /** The last measured frame's GPU busy time (`NativeGpuFrameTiming.busyMs`). */
  gpuBusyMs?: number;
  /** The last measured frame's idle gap (`NativeGpuFrameTiming.idleGapMs`). */
  gpuIdleGapMs?: number;
  /** Frames measured since the window opened. */
  gpuTimedFrames?: number;
  /** Every frame measured since the previous poll, oldest first. */
  gpuFrames?: readonly NativeGpuFrameTiming[];
  /** Frames draw into the host's persistent output texture (buffer age 1
   * after its first frame), not straight into the drawable (age 0). */
  outputTexture?: boolean;
  /** Presents the output texture skipped for want of a drawable. */
  skippedPresents?: number;
}
/** One presented frame's GPU time, from Metal command-buffer timestamps
 * (metal.mm `GpuAttribution::measure`). All in ms. GPU-timeline stamps
 * include time the GPU spent on other processes' work while a buffer ran,
 * so busy is an upper bound on this frame's own work. */
export interface NativeGpuFrameTiming {
  /** The acquired frame's id (`NativeSkiaAcquiredFrame.id`). */
  readonly frame: number;
  /** The frame's window: from the earlier of the marker's GPUStartTime
   * (committed at acquire) and its first Skia buffer's to its present's
   * GPUEndTime, clipped to start no sooner than the previous measured frame's
   * last GPU end. Includes GPU idle while the CPU composed. */
  readonly frameMs: number;
  /** Union of the GPU spans of the frame's Skia buffers (those created since
   * the previous measured present's commit and before its own) and its
   * present buffer, each clipped to start no sooner than the window, plus
   * what any late span (`lateSpans`) adds. Late spans are not clipped (their
   * time ran before an earlier frame's present, where it was not counted), so
   * busyMs exceeds frameMs only when lateSpans > 0, by at most their length.
   * Idle between buffers excluded. */
  readonly busyMs: number;
  /** frameMs less the in-window part of busyMs: the GPU waiting on the CPU. */
  readonly idleGapMs: number;
  /** Present GPUEndTime less the later of the window's start and the CPU time
   * after Skia's final submit: GPU work not hidden behind CPU work. */
  readonly tailMs: number;
  /** The frame's own Skia command buffers. */
  readonly buffers: number;
  /** Spans counted here that belonged to an earlier frame but completed after
   * that frame was measured (their handler ran late). */
  readonly lateSpans: number;
}
const gpuTimingRow = (r: Float64Array): NativeGpuFrameTiming => ({
  frame: r[0]!,
  frameMs: r[1]!,
  busyMs: r[2]!,
  idleGapMs: r[3]!,
  tailMs: r[4]!,
  buffers: r[5]!,
  lateSpans: r[6]!,
});
export interface NativeSkiaEvent {
  readonly values: Float64Array;
  readonly text: string;
}
export interface NativeSkiaAcquiredFrame extends SkiaDesktopAcquiredFrame {
  readonly id: number;
  /** Shows the frame (`damage` defaults to all of it). False when the host
   * had no drawable to show it in: the surface keeps the frame, and the next
   * present shows it, so a caller with nothing new to draw should present
   * again (a full `drawNow`). */
  present(damage?: OutputDamage): boolean;
}
export interface NativeTextAccessibility {
  readonly lines: readonly (readonly [number, number])[] | null;
  readonly selections: readonly (readonly [number, number])[];
  readonly multiline: boolean;
  readonly token: number;
  readonly revision: number;
  readonly label: string;
  readonly text: string;
  readonly anchor: number;
  readonly focus: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly readOnly: boolean;
  readonly protected: boolean;
  readonly composing: boolean;
}
/** The OS resized the target while a frame was being acquired or painted.
 * The receipt must still be released; callers may retry with fresh geometry. */
export class NativeSkiaGeometryChanged extends Error {}
/** The GPU device was lost (the host's Skia context is abandoned): no frame
 * can be acquired or presented again in this window. Callers treat frames as
 * unavailable; the receipt of a frame already out must still be released. */
export class NativeSkiaDeviceLost extends Error {}
// metal.mm's `require(…, "GPU context lost")` in ys_frame_acquire and
// ys_frame_present, word for word.
const DEVICE_LOST = "GPU context lost";
const isDeviceLost = (error: unknown): error is Error =>
  error instanceof Error && error.message === DEVICE_LOST;

/** Test-only presentation faults and readback (metal.mm `ys_host_test`). A
 * window has them only when made with failure stage 5; never otherwise. */
export interface NativeMetalTestHooks {
  /** The next present finds no drawable, as an occluded window's would. */
  dropNextDrawable(): void;
  /** The next acquire fails after making its output handle. */
  failNextAcquire(): void;
  /** Abandons the host's Skia context, as a lost GPU device does. */
  abandonContext(): void;
  /** RGBA of (x, y) in the last drawable a present copied into, once its
   * present buffer has completed. Throws when nothing was presented. */
  drawablePixel(x: number, y: number): number[];
}

export interface NativeSkiaWindow {
  /** Test-only; see NativeMetalTestHooks. Absent on every ordinary window. */
  readonly testHooks?: NativeMetalTestHooks;
  /** ANGLE-enabled libraries only. Borrows a worker WebGL surface's newest
   *  published frame (GPU-synchronised), or null when nothing new arrived. */
  importWorkerSurface(surface: number): API.SkiaImage | null;
  textAccessibilityGeometry(
    query:
      | ((
          token: number,
          revision: number,
          start: number,
          end: number,
        ) => { left: number; top: number; width: number; height: number } | null)
      | null,
    hit?:
      | ((
          token: number,
          revision: number,
          x: number,
          y: number,
        ) => { start: number; end: number } | null)
      | null,
  ): void;
  poll(): NativeSkiaStatus;
  events(): NativeSkiaEvent[];
  acquireFrame(geometry: SkiaDesktopGeometry): NativeSkiaAcquiredFrame;
  resize(width: number, height: number): void;
  capture(value: boolean): void;
  relativeMouse(value: boolean): void;
  windowInfo(): { id: number; left: number; top: number };
  textInput(
    rect: { left: number; top: number; width: number; height: number } | null,
    active?: boolean,
  ): void;
  textInputActive(): boolean;
  textAccessibility(snapshot: NativeTextAccessibility | null): void;
  /** Publishes the desktop's accessibility tree (accessibility-tree.h), as
   *  the JSON the native bridge validates; "" clears it. */
  accessibilityTree(json: string): void;
  /** Answers the bridge's frame requests: where `widget` of `root` is, in
   *  the window's top-left coordinates, or null; null stops answering. */
  accessibilityTreeFrames(
    frame:
      | ((
          root: number,
          widget: number,
        ) => { left: number; top: number; width: number; height: number } | null)
      | null,
  ): void;
  readClipboardText(): string | null;
  writeClipboardText(text: string): boolean;
  /** The clipboard's HTML, or null when it holds none. */
  readClipboardImage(): Uint8Array | null;
  writeClipboardImage(png: Uint8Array): boolean;
  readClipboardHtml(): string | null;
  /** Offer one piece of content as both plain text and HTML. */
  writeClipboardRich(text: string, html: string): boolean;
  exportFile(name: string, bytes: Uint8Array): boolean;
  exportFiles(files: readonly FileDragEntry[]): boolean;
  fileExportPending(): boolean;
  /** Hand a finished PDF to the macOS print panel, shown as a sheet on this
   *  window; with `destination`, save the job to that file with no panel.
   *  Poll `printStatus` for the outcome. */
  printPdf(
    pdf: Uint8Array,
    options: { readonly title: string; readonly landscape: boolean; readonly destination?: string },
  ): void;
  /** `pending` while the panel shows, then `printed` or `cancelled`; throws
   *  the failure. */
  printStatus(): "pending" | "printed" | "cancelled";
  dispose(): void;
}

/** Native Skia's direct used object API. The dylib stays loaded for process
 * lifetime; resource/window disposal is explicit and independent of dlclose. */
export function createNativeSkia(
  path: string,
  diagnostic?: (operation: string, duration: number) => void,
  options: { readonly systemFontFallback?: boolean } = {},
) {
  let library = libraries.get(path);
  if (!library) {
    library = openLibrary(path);
    libraries.set(path, library);
  }
  const s = library.symbols;
  if (s.ys_version() !== 1) throw new Error("Unsupported native Skia ABI");
  let disposed = false;
  const resources = new Set<Resource>();
  const windows = new Set<NativeSkiaWindow>();
  const srgb = Object.freeze({ nativeSkiaColorSpace: "sRGB" });
  function error(): Error {
    return new Error(String(s.ys_error()));
  }
  function status(value: number): number {
    if (value < 0 || !Number.isFinite(value)) throw error();
    return value;
  }
  function allocated(value: number): number {
    if (!value) throw error();
    return value;
  }
  function timed<T>(operation: string, call: () => T): T {
    if (!diagnostic) return call();
    const begin = performance.now();
    try {
      return call();
    } finally {
      diagnostic(operation, performance.now() - begin);
    }
  }
  function live(): void {
    if (disposed) throw new Error("Native Skia owner disposed");
  }
  function colorSpace(space: API.SkiaColorSpace = srgb): void {
    if (space !== srgb) throw new Error("Foreign or unsupported native color space");
  }
  function imageInfo(info: API.SkiaImageInfo): void {
    colorSpace(info.colorSpace);
    if (info.colorType.value !== 4 || info.alphaType.value !== 3)
      throw new Error("Expected RGBA_8888/Unpremul/sRGB pixel metadata");
    if (
      !Number.isSafeInteger(info.width) ||
      !Number.isSafeInteger(info.height) ||
      info.width < 1 ||
      info.height < 1 ||
      info.width > 16384 ||
      info.height > 16384
    )
      throw new Error("Invalid image dimensions");
  }
  class Resource {
    #handle: number;
    constructor(handle: number) {
      if (disposed) {
        if (handle) status(s.ys_release(handle));
        throw new Error("Native Skia owner disposed");
      }
      this.#handle = allocated(handle);
      resources.add(this);
    }
    get handle(): number {
      live();
      if (!this.#handle) throw new Error("Native Skia resource disposed");
      return this.#handle;
    }
    assertLive(): void {
      live();
      if (!this.#handle) throw new Error("Native Skia resource disposed");
    }
    delete(): void {
      if (!this.#handle) return;
      const h = this.#handle;
      status(s.ys_release(h));
      this.#handle = 0;
      resources.delete(this);
    }
  }
  function handle(value: object | null | undefined): number {
    if (value == null) return 0;
    if (!(value instanceof Resource)) throw new Error("Foreign Skia resource");
    return value.handle;
  }
  class SvgDocument extends Resource implements API.SkiaSvgDocument {
    width: number | null = null;
    height: number | null = null;
    render(canvas: API.SkiaCanvas, x: number, y: number, width: number, height: number) {
      status(s.ys_svg_render(handle(canvas), this.handle, x, y, width, height));
    }
  }
  class Paint extends Resource implements API.SkiaPaint {
    constructor() {
      super(s.ys_paint_create());
    }
    getColor() {
      const out = new Float32Array(4);
      status(s.ys_paint_get_color(this.handle, out, out));
      return out;
    }
    setColor(value: API.InputColor, space?: API.SkiaColorSpace) {
      colorSpace(space);
      const c = floats4(value);
      status(s.ys_paint_color(this.handle, ...c));
    }
    setAlphaf(value: number) {
      status(s.ys_paint_alpha(this.handle, value));
    }
    setAntiAlias(value: boolean) {
      status(s.ys_paint_antialias(this.handle, +value));
    }
    setStyle(value: API.PaintStyle) {
      status(s.ys_paint_style(this.handle, value.value));
    }
    setBlendMode(value: API.SkiaEnum) {
      status(s.ys_paint_blend(this.handle, value.value));
    }
    setStrokeWidth(value: number) {
      status(s.ys_paint_stroke_width(this.handle, value));
    }
    setStrokeMiter(value: number) {
      status(s.ys_paint_stroke_miter(this.handle, value));
    }
    setStrokeCap(value: API.StrokeCap) {
      status(s.ys_paint_cap(this.handle, value.value));
    }
    setStrokeJoin(value: API.StrokeJoin) {
      status(s.ys_paint_join(this.handle, value.value));
    }
    setShader(value: API.SkiaShader | null) {
      status(s.ys_paint_shader(this.handle, handle(value)));
    }
    setColorFilter(value: API.SkiaColorFilter | null) {
      status(s.ys_paint_color_filter(this.handle, handle(value)));
    }
    setImageFilter(value: API.SkiaImageFilter | null) {
      status(s.ys_paint_image_filter(this.handle, handle(value)));
    }
    setMaskFilter(value: API.SkiaMaskFilter | null) {
      status(s.ys_paint_mask_filter(this.handle, handle(value)));
    }
    setPathEffect(value: API.SkiaPathEffect | null) {
      status(s.ys_paint_path_effect(this.handle, handle(value)));
    }
  }
  class Path extends Resource implements API.SkiaPath {
    setFillType(value: API.FillType) {
      status(s.ys_path_fill(this.handle, value.value));
    }
  }
  class PathBuilder extends Resource implements API.SkiaPathBuilder {
    constructor() {
      super(s.ys_path_builder());
    }
    moveTo(x: number, y: number) {
      status(s.ys_path_move(this.handle, x, y));
      return this;
    }
    lineTo(x: number, y: number) {
      status(s.ys_path_line(this.handle, x, y));
      return this;
    }
    close() {
      status(s.ys_path_close(this.handle));
    }
    quadTo(x1: number, y1: number, x2: number, y2: number) {
      status(s.ys_path_quad(this.handle, x1, y1, x2, y2));
      return this;
    }
    cubicTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
      status(s.ys_path_cubic(this.handle, x1, y1, x2, y2, x, y));
      return this;
    }
    arcToOval(oval: API.InputRect, start: number, sweep: number, move: boolean) {
      const r = floats(oval, 4);
      status(s.ys_path_arc(this.handle, r, r, start, sweep, +move));
      return this;
    }
    conicTo(x1: number, y1: number, x: number, y: number, weight: number) {
      status(s.ys_path_conic(this.handle, x1, y1, x, y, weight));
      return this;
    }
    arcToTangent(x1: number, y1: number, x: number, y: number, radius: number) {
      status(s.ys_path_tangent(this.handle, x1, y1, x, y, radius));
      return this;
    }
    addRect(value: API.InputRect) {
      const r = floats(value, 4);
      status(s.ys_path_add_rect(this.handle, r, r, 0));
      return this;
    }
    addOval(value: API.InputRect) {
      const r = floats(value, 4);
      status(s.ys_path_add_rect(this.handle, r, r, 1));
      return this;
    }
    addRRect(value: API.InputRRect) {
      const r = floats(value, 12);
      status(s.ys_path_add_rect(this.handle, r, r, 2));
      return this;
    }
    addCircle(x: number, y: number, radius: number) {
      status(s.ys_path_add_circle(this.handle, x, y, radius));
      return this;
    }
    addArc(value: API.InputRect, start: number, sweep: number) {
      return this.arcToOval(value, start, sweep, true);
    }
    addVerbsPointsWeights(verbs: Uint8Array, points: Float32Array, weights?: Float32Array) {
      const w = weights ?? new Float32Array(0);
      // ys_path_add_verbs checks the spans and that each value is finite.
      status(s.ys_path_add_verbs(this.handle, verbs, verbs, points, points, w, w));
      return this;
    }
    detach() {
      return new Path(s.ys_path_detach(this.handle));
    }
    detachAndDelete() {
      const result = new Path(s.ys_path_detach(this.handle));
      this.delete();
      return result;
    }
  }
  class Image extends Resource implements API.SkiaImage {
    width() {
      return status(s.ys_image_width(this.handle));
    }
    height() {
      return status(s.ys_image_height(this.handle));
    }
    makeShaderOptions(
      tx: API.TileMode,
      ty: API.TileMode,
      filter: API.FilterMode,
      mip: API.MipmapMode,
      local: API.InputMatrix = identity,
    ) {
      const m = floats(local, 9);
      return new Resource(
        s.ys_image_shader(this.handle, tx.value, ty.value, filter.value, mip.value, m, m),
      );
    }
    encodeToBytes(format?: API.EncodedImageFormat, quality = 100) {
      if (format && format.value !== 4 && format.value !== 3)
        throw new Error("Native image encoding supports PNG and JPEG");
      const h =
        format?.value === 3
          ? s.ys_image_jpeg(this.handle, Math.round(quality))
          : s.ys_image_png(this.handle);
      if (!h) return null;
      const data = new Resource(h);
      try {
        const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
        status(s.ys_bytes_copy(data.handle, bytes, bytes));
        return bytes;
      } finally {
        data.delete();
      }
    }
  }
  class Canvas extends Resource implements API.SkiaCanvas {
    getTotalMatrix(): number[] {
      const out = new Float32Array(9);
      status(s.ys_canvas_matrix(this.handle, out, out));
      return Array.from(out);
    }
    drawPicture(picture: API.SkiaPicture) {
      if (!(picture instanceof Picture)) throw new Error("Foreign Skia picture");
      status(s.ys_canvas_picture(this.handle, picture.handle));
    }
    quickReject(value: API.InputRect): boolean {
      const r = floats(value, 4);
      const result = s.ys_canvas_quick_reject(this.handle, r, r);
      status(result);
      return result === 1;
    }
    makeSurface(info: API.SkiaImageInfo) {
      colorSpace(info.colorSpace);
      if (info.colorType.value !== 4) throw new Error("Expected RGBA surface");
      const h = s.ys_canvas_surface(this.handle, info.width, info.height, info.alphaType.value);
      return h ? new Surface(h) : null;
    }
    clear(value: API.InputColor) {
      const c = floats4(value);
      status(s.ys_canvas_clear(this.handle, ...c));
    }
    save() {
      return status(s.ys_canvas_save(this.handle));
    }
    restore() {
      status(s.ys_canvas_restore(this.handle));
    }
    saveLayer(
      paint?: API.SkiaPaint,
      bounds?: API.InputRect | null,
      backdrop?: API.SkiaImageFilter | null,
      flags = 0,
      tile: API.TileMode = enumeration(0),
    ) {
      const b = bounds ? floats(bounds, 4) : emptyFloats;
      return status(
        s.ys_canvas_save_layer(
          this.handle,
          handle(paint),
          b,
          b,
          handle(backdrop),
          flags,
          tile.value,
        ),
      );
    }
    translate(x: number, y: number) {
      status(s.ys_canvas_translate(this.handle, x, y));
    }
    scale(x: number, y: number) {
      status(s.ys_canvas_scale(this.handle, x, y));
    }
    rotate(angle: number, x: number, y: number) {
      status(s.ys_canvas_rotate(this.handle, angle, x, y));
    }
    concat(value: API.InputMatrix) {
      const m = floats(value, 9);
      status(s.ys_canvas_concat(this.handle, m, m));
    }
    clipRect(value: API.InputRect, op: API.ClipOp, aa: boolean) {
      const r = floats(value, 4);
      status(s.ys_clip_rect(this.handle, r, r, op.value, +aa));
    }
    clipRRect(value: API.InputRRect, op: API.ClipOp, aa: boolean) {
      const r = floats(value, 12);
      status(s.ys_clip_rrect(this.handle, r, r, op.value, +aa));
    }
    clipPath(path: API.SkiaPath, op: API.ClipOp, aa: boolean) {
      status(s.ys_clip_path(this.handle, handle(path), op.value, +aa));
    }
    drawPaint(paint: API.SkiaPaint) {
      status(s.ys_canvas_paint(this.handle, handle(paint)));
    }
    drawArc(
      value: API.InputRect,
      start: number,
      sweep: number,
      center: boolean,
      paint: API.SkiaPaint,
    ) {
      const r = floats(value, 4);
      status(s.ys_canvas_arc(this.handle, r, r, start, sweep, +center, handle(paint)));
    }
    drawPoints(mode: API.SkiaEnum, xy: Float32Array, paint: API.SkiaPaint) {
      status(s.ys_canvas_points(this.handle, mode.value, xy, xy, handle(paint)));
    }
    restoreToCount(count: number) {
      status(s.ys_canvas_restore_count(this.handle, count));
    }
    skew(sx: number, sy: number) {
      this.concat([1, sx, 0, sy, 1, 0, 0, 0, 1]);
    }
    drawRect(value: API.InputRect, paint: API.SkiaPaint) {
      const r = floats(value, 4);
      status(s.ys_canvas_rect(this.handle, r, r, handle(paint)));
    }
    drawOval(value: API.InputRect, paint: API.SkiaPaint) {
      const r = floats(value, 4);
      status(s.ys_canvas_oval(this.handle, r, r, handle(paint)));
    }
    drawRRect(value: API.InputRRect, paint: API.SkiaPaint) {
      const r = floats(value, 12);
      status(s.ys_canvas_rrect(this.handle, r, r, handle(paint)));
    }
    drawDRRect(outer: API.InputRRect, inner: API.InputRRect, paint: API.SkiaPaint) {
      const a = floats(outer, 12),
        b = floats(inner, 12);
      status(s.ys_canvas_drrect(this.handle, a, a, b, b, handle(paint)));
    }
    drawCircle(x: number, y: number, radius: number, paint: API.SkiaPaint) {
      status(s.ys_canvas_circle(this.handle, x, y, radius, handle(paint)));
    }
    drawLine(x: number, y: number, x2: number, y2: number, paint: API.SkiaPaint) {
      status(s.ys_canvas_line(this.handle, x, y, x2, y2, handle(paint)));
    }
    drawPath(path: API.SkiaPath, paint: API.SkiaPaint) {
      status(s.ys_canvas_path(this.handle, handle(path), handle(paint)));
    }
    drawParagraph(paragraph: API.SkiaParagraph, x: number, y: number) {
      status(s.ys_paragraph_paint(handle(paragraph), this.handle, x, y));
    }
    drawImage(image: API.SkiaImage, x: number, y: number, paint?: API.SkiaPaint | null) {
      status(s.ys_canvas_draw_image(this.handle, handle(image), x, y, handle(paint)));
    }
    drawImageRectOptions(
      image: API.SkiaImage,
      source: API.InputRect,
      dest: API.InputRect,
      filter: API.FilterMode,
      mip: API.MipmapMode,
      paint?: API.SkiaPaint | null,
    ) {
      const a = floats(source, 4),
        b = floats(dest, 4);
      status(
        s.ys_canvas_image_rect(
          this.handle,
          handle(image),
          a,
          a,
          b,
          b,
          filter.value,
          mip.value,
          handle(paint),
        ),
      );
    }
    readPixels(x: number, y: number, info: API.SkiaImageInfo) {
      // Documents read straight RGBA; a premultiplied read is the damage
      // verifier's scratch comparison (`yore.skia.damageVerify`).
      const alpha = info.alphaType.value;
      imageInfo(alpha === 2 ? { ...info, alphaType: enumeration(3) } : info);
      const out = new Uint8Array(info.width * info.height * 4);
      return status(s.ys_canvas_read(this.handle, x, y, info.width, info.height, out, out, alpha))
        ? out
        : null;
    }
    writePixels(
      pixels: Uint8Array | number[],
      width: number,
      height: number,
      x: number,
      y: number,
      alpha = enumeration(3),
      color = enumeration(4),
      space: API.SkiaColorSpace = srgb,
    ) {
      imageInfo({ width, height, colorType: color, alphaType: alpha, colorSpace: space });
      const bytes = byteView(pixels);
      return !!status(s.ys_canvas_write(this.handle, x, y, width, height, bytes, bytes));
    }
  }
  class Surface extends Resource implements API.SkiaSurface {
    #canvas: Canvas | undefined;
    width() {
      return status(s.ys_surface_width(this.handle));
    }
    height() {
      return status(s.ys_surface_height(this.handle));
    }
    getCanvas() {
      this.assertLive();
      return (this.#canvas ??= new Canvas(s.ys_surface_canvas(this.handle)));
    }
    flush() {
      timed("surface.flush", () => status(s.ys_surface_flush(this.handle)));
    }
    makeImageSnapshot(bounds?: API.InputIRect) {
      if (!bounds) return new Image(s.ys_surface_snapshot(this.handle));
      if (bounds.length !== 4) throw new Error("Invalid snapshot bounds");
      const rect = Int32Array.from(bounds);
      return new Image(s.ys_surface_snapshot_rect(this.handle, rect, rect));
    }
    override delete() {
      this.#canvas?.delete();
      super.delete();
    }
    dispose() {
      this.delete();
    }
  }
  /** An SkPicture. Owned by whoever finished the recording; released once
   *  (a second `delete()` is a no-op), and by the owner's `dispose()`. */
  class Picture extends Resource implements API.SkiaPicture {
    approximateBytesUsed() {
      return status(s.ys_picture_bytes(this.handle));
    }
  }
  /** CanvasKit's PictureRecorder. Like CanvasKit's, it owns the canvas
   *  `beginRecording` returns: the canvas is released at finish and at
   *  `delete()`, so callers never delete it. */
  class PictureRecorder extends Resource implements API.SkiaPictureRecorder {
    #canvas: Canvas | null = null;
    constructor() {
      super(s.ys_recorder_create());
    }
    beginRecording(bounds: API.InputRect) {
      if (this.#canvas) throw new Error("Recording already begun");
      const r = floats(bounds, 4);
      this.#canvas = new Canvas(s.ys_recorder_begin(this.handle, r, r));
      return this.#canvas;
    }
    finishRecordingAsPicture() {
      if (!this.#canvas) throw new Error("Recording not begun");
      const canvas = this.#canvas;
      this.#canvas = null;
      try {
        return new Picture(s.ys_recorder_finish(this.handle));
      } finally {
        canvas.delete();
      }
    }
    override delete() {
      this.#canvas?.delete();
      this.#canvas = null;
      super.delete();
    }
  }
  class TextStyle {
    readonly value: API.SkiaTextStyle;
    constructor(value: API.SkiaTextStyle) {
      this.value = structuredClone(value);
    }
  }
  class ParagraphStyle {
    readonly value: API.SkiaParagraphStyle;
    constructor(value: API.SkiaParagraphStyle) {
      this.value = structuredClone(value);
    }
  }
  function textStyle(value: API.SkiaTextStyle): Resource {
    const black = [0, 0, 0, 1];
    const values = Float64Array.from([
      value.fontSize ?? 14,
      value.fontStyle?.weight?.value ?? 400,
      value.fontStyle?.width?.value ?? 5,
      value.fontStyle?.slant?.value ?? 0,
      value.heightMultiplier ?? NaN,
      +(value.halfLeading ?? false),
      value.letterSpacing ?? 0,
      value.decoration ?? 0,
      value.decorationStyle?.value ?? 0,
      value.decorationThickness ?? 1,
      +(value.backgroundColor !== undefined),
      ...floats(value.color ?? black, 4),
      ...floats(value.decorationColor ?? black, 4),
      ...floats(value.backgroundColor ?? black, 4),
      value.baselineShift ?? 0,
      ...(value.shadows?.length
        ? [
            value.shadows.length,
            ...value.shadows.flatMap((shadow) => [
              ...floats(shadow.color ?? black, 4),
              shadow.offset?.[0] ?? 0,
              shadow.offset?.[1] ?? 0,
              shadow.blurRadius ?? 0,
            ]),
          ]
        : []),
    ]);
    const names = familyBytes(value.fontFamilies);
    const axes = Float64Array.from(
      (value.fontVariations ?? []).flatMap(({ axis, value }) => {
        if (!/^[\x20-\x7e]{4}$/.test(axis)) throw new Error("Invalid font variation tag");
        return [
          ((axis.charCodeAt(0) << 24) |
            (axis.charCodeAt(1) << 16) |
            (axis.charCodeAt(2) << 8) |
            axis.charCodeAt(3)) >>>
            0,
          value,
        ];
      }),
    );
    return new Resource(s.ys_text_style(values, values, names, names, axes, axes));
  }
  class Fonts extends Resource implements API.SkiaTypefaceFontProvider {
    constructor() {
      // Desktop hosts may use OS fonts only after the registered asset stack.
      // Deterministic/test clients retain the strict asset-only default.
      super(options.systemFontFallback ? s.ys_fonts_create_system() : s.ys_fonts_create());
    }
    registerFont(input: ArrayBuffer | Uint8Array, family: string) {
      if (family.includes("\0")) throw new Error("Invalid font family");
      const bytes = byteView(input);
      status(s.ys_fonts_register(this.handle, bytes, bytes, family));
    }
    registerSystemFamily(family: string, alias: string) {
      if (!family || !alias || family.includes("\0") || alias.includes("\0"))
        throw new Error("Invalid system font family or alias");
      return status(s.ys_fonts_register_system(this.handle, family, alias)) === 1;
    }
    countFamilies() {
      return status(s.ys_fonts_count(this.handle));
    }
  }
  // The provider already owns one persistent SkParagraph collection
  // (bindings.cc), with its host's fallback policy; a collection here names it.
  class FontCollection implements API.SkiaFontCollection {
    fonts: Fonts | null = null;
    setDefaultFontManager(fonts: API.SkiaTypefaceFontProvider | null) {
      live();
      if (fonts !== null && !(fonts instanceof Fonts)) throw new Error("Foreign font provider");
      this.fonts = fonts;
    }
    enableFontFallback() {
      live();
    }
    delete() {
      this.fonts = null;
    }
  }
  class Paragraph extends Resource implements API.SkiaParagraph {
    #metrics = new Float64Array(7);
    refreshMetrics() {
      status(s.ys_paragraph_metrics(this.handle, this.#metrics, this.#metrics));
    }
    layout(width: number) {
      const scratch = new Float64Array(5);
      timed("paragraph.layout", () =>
        status(s.ys_paragraph_layout(this.handle, width, scratch, scratch)),
      );
      this.refreshMetrics();
    }
    getHeight() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 0, "Skia paragraph metrics");
    }
    getAlphabeticBaseline() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 1, "Skia paragraph metrics");
    }
    getLongestLine() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 2, "Skia paragraph metrics");
    }
    getMinIntrinsicWidth() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 3, "Skia paragraph metrics");
    }
    getMaxIntrinsicWidth() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 4, "Skia paragraph metrics");
    }
    getLineMetrics(): API.SkiaLineMetrics[] {
      const count = status(s.ys_paragraph_lines(this.handle, empty, empty));
      const values = new Float64Array(count * 12);
      if (count) status(s.ys_paragraph_lines(this.handle, values, values));
      return Array.from({ length: count }, (_, index) => {
        const at = index * 12;
        return {
          startIndex: requiredNumberAt(values, at, "Skia native output"),
          endIndex: requiredNumberAt(values, at + 1, "Skia native output"),
          endExcludingWhitespaces: requiredNumberAt(values, at + 2, "Skia native output"),
          endIncludingNewline: requiredNumberAt(values, at + 3, "Skia native output"),
          isHardBreak: requiredNumberAt(values, at + 4, "Skia native output") !== 0,
          ascent: requiredNumberAt(values, at + 5, "Skia native output"),
          descent: requiredNumberAt(values, at + 6, "Skia native output"),
          height: requiredNumberAt(values, at + 7, "Skia native output"),
          width: requiredNumberAt(values, at + 8, "Skia native output"),
          left: requiredNumberAt(values, at + 9, "Skia native output"),
          baseline: requiredNumberAt(values, at + 10, "Skia native output"),
          lineNumber: requiredNumberAt(values, at + 11, "Skia native output"),
        };
      });
    }
    getNumberOfLines() {
      this.assertLive();
      return requiredNumberAt(this.#metrics, 5, "Skia paragraph metrics");
    }
    unresolvedCodepoints() {
      const count = status(s.ys_paragraph_missing(this.handle, empty, empty));
      const result = new Uint32Array(count);
      if (count) status(s.ys_paragraph_missing(this.handle, result, result));
      return Array.from(result);
    }
    getGlyphPositionAtCoordinate(x: number, y: number) {
      const result = new Uint32Array(2);
      status(s.ys_paragraph_glyph(this.handle, x, y, result, result));
      return {
        pos: requiredNumberAt(result, 0, "Skia native output"),
        affinity: enumeration(requiredNumberAt(result, 1, "Skia native output")),
      };
    }
    getClosestGlyphInfoAtCoordinate(x: number, y: number): API.SkiaGlyphInfo | null {
      const result = new Float64Array(8);
      if (!status(s.ys_paragraph_glyph_info(this.handle, x, y, result, result))) return null;
      return {
        graphemeClusterTextRange: {
          start: requiredNumberAt(result, 0, "Skia native output"),
          end: requiredNumberAt(result, 1, "Skia native output"),
        },
        graphemeLayoutBounds: Array.from(result.subarray(2, 6)),
        dir: enumeration(requiredNumberAt(result, 6, "Skia native output")),
        isEllipsis: requiredNumberAt(result, 7, "Skia native output") !== 0,
      };
    }
    #rects(placeholders: boolean, start: number, end: number, height: number, width: number) {
      const count = status(
        s.ys_paragraph_rects(this.handle, +placeholders, start, end, height, width, empty, empty),
      );
      const out = new Float32Array(count * 5);
      if (count)
        status(
          s.ys_paragraph_rects(this.handle, +placeholders, start, end, height, width, out, out),
        );
      return Array.from({ length: count }, (_, i) => ({
        rect: out.slice(i * 5, i * 5 + 4),
        dir: enumeration(requiredNumberAt(out, i * 5 + 4, "Skia native output")),
      }));
    }
    getRectsForPlaceholders() {
      return this.#rects(true, 0, 0, 0, 0);
    }
    getRectsForRange(
      start: number,
      end: number,
      height: API.RectHeightStyle,
      width: API.RectWidthStyle,
    ) {
      return this.#rects(false, start, end, height.value, width.value);
    }
  }
  class Builder extends Resource implements API.SkiaParagraphBuilder {
    prepareAsync() {
      status(s.ys_builder_async_prepare(this.handle));
    }
    async buildAsync(layout: { width: number; mode: "fixed" | "intrinsic" | "at-least" }) {
      const modes = { fixed: 0, intrinsic: 1, "at-least": 2 } as const;
      const job = new Resource(
        s.ys_builder_layout_job(this.handle, layout.width, modes[layout.mode]),
      );
      let paragraph: Paragraph | undefined;
      const errors: unknown[] = [];
      try {
        while (!status(s.ys_paragraph_job_ready(job.handle)))
          await new Promise<void>((resolve) => setTimeout(resolve, 1));
        paragraph = new Paragraph(s.ys_paragraph_job_take(job.handle));
        paragraph.refreshMetrics();
      } catch (error) {
        errors.push(error);
      }
      try {
        job.delete();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) {
        try {
          paragraph?.delete();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length === 1) throw errors[0];
        throw new AggregateError(errors, "Native paragraph job failed");
      }
      return paragraph!;
    }
    addText(text: string) {
      const bytes = encoder.encode(text);
      status(s.ys_builder_text(this.handle, bytes, bytes));
    }
    build() {
      return new Paragraph(timed("paragraph.build", () => s.ys_builder_build(this.handle)));
    }
    pop() {
      status(s.ys_builder_pop(this.handle));
    }
    pushStyle(value: object) {
      if (!(value instanceof TextStyle)) throw new Error("Foreign text style");
      const style = textStyle(value.value);
      try {
        status(s.ys_builder_push(this.handle, style.handle));
      } finally {
        style.delete();
      }
    }
    pushPaintStyle(value: object, foreground: API.SkiaPaint, background: API.SkiaPaint) {
      if (!(value instanceof TextStyle)) throw new Error("Foreign text style");
      const style = textStyle(value.value);
      try {
        status(
          s.ys_builder_push_paint(
            this.handle,
            style.handle,
            handle(foreground),
            handle(background),
          ),
        );
      } finally {
        style.delete();
      }
    }
    addPlaceholder(
      width = 0,
      height = 0,
      alignment = enumeration(0),
      baseline = enumeration(0),
      offset = 0,
    ) {
      status(
        s.ys_builder_placeholder(
          this.handle,
          width,
          height,
          alignment.value,
          baseline.value,
          offset,
        ),
      );
    }
  }
  const kit: API.SkiaApi = {
    Paint,
    PictureRecorder,
    PathBuilder,
    TextStyle,
    ParagraphStyle,
    PaintStyle: { Fill: enumeration(0), Stroke: enumeration(1) },
    TileMode: {
      Mirror: enumeration(2),
      Clamp: enumeration(0),
      Repeat: enumeration(1),
      Decal: enumeration(3),
    },
    FilterMode: { Nearest: enumeration(0), Linear: enumeration(1) },
    MipmapMode: { None: enumeration(0) },
    BlendMode: {
      Clear: enumeration(0),
      Src: enumeration(1),
      Dst: enumeration(2),
      SrcOver: enumeration(3),
      DstOver: enumeration(4),
      SrcIn: enumeration(5),
      DstIn: enumeration(6),
      SrcOut: enumeration(7),
      DstOut: enumeration(8),
      SrcATop: enumeration(9),
      DstATop: enumeration(10),
      Xor: enumeration(11),
      Plus: enumeration(12),
      Modulate: enumeration(13),
      Screen: enumeration(14),
      Overlay: enumeration(15),
      Darken: enumeration(16),
      Lighten: enumeration(17),
      ColorDodge: enumeration(18),
      ColorBurn: enumeration(19),
      HardLight: enumeration(20),
      SoftLight: enumeration(21),
      Difference: enumeration(22),
      Exclusion: enumeration(23),
      Multiply: enumeration(24),
      Hue: enumeration(25),
      Saturation: enumeration(26),
      Color: enumeration(27),
      Luminosity: enumeration(28),
    },
    PointMode: { Points: enumeration(0), Lines: enumeration(1), Polygon: enumeration(2) },
    PathOp: {
      Difference: enumeration(0),
      Intersect: enumeration(1),
      Union: enumeration(2),
      XOR: enumeration(3),
    },
    ClipOp: { Difference: enumeration(0), Intersect: enumeration(1) },
    BlurStyle: { Normal: enumeration(0) },
    ColorType: { RGBA_8888: enumeration(4) },
    AlphaType: { Unpremul: enumeration(3), Premul: enumeration(2) },
    ColorSpace: { SRGB: srgb },
    ImageFormat: { PNG: enumeration(4), JPEG: enumeration(3) },
    StrokeCap: { Butt: enumeration(0), Round: enumeration(1), Square: enumeration(2) },
    StrokeJoin: { Miter: enumeration(0), Round: enumeration(1), Bevel: enumeration(2) },
    FillType: { Winding: enumeration(0), EvenOdd: enumeration(1) },
    // SkPath::Verb, as CanvasKit numbers them.
    MOVE_VERB: 0,
    LINE_VERB: 1,
    QUAD_VERB: 2,
    CONIC_VERB: 3,
    CUBIC_VERB: 4,
    CLOSE_VERB: 5,
    FontSlant: { Upright: enumeration(0), Italic: enumeration(1), Oblique: enumeration(2) },
    FontWeight: { Normal: enumeration(400), Bold: enumeration(700) },
    TextAlign: {
      Left: enumeration(0),
      Right: enumeration(1),
      Center: enumeration(2),
      Justify: enumeration(3),
    },
    TextDirection: { RTL: enumeration(0), LTR: enumeration(1) },
    RectHeightStyle: { Max: enumeration(1), Tight: enumeration(0) },
    RectWidthStyle: { Tight: enumeration(0) },
    DecorationStyle: { Dotted: enumeration(2) },
    PlaceholderAlignment: { Baseline: enumeration(0) },
    TextBaseline: { Alphabetic: enumeration(0) },
    UnderlineDecoration: 1,
    textBaselineShift: true,
    LineThroughDecoration: 4,
    get TRANSPARENT() {
      return Float32Array.of(0, 0, 0, 0);
    },
    get BLACK() {
      return Float32Array.of(0, 0, 0, 1);
    },
    get WHITE() {
      return Float32Array.of(1, 1, 1, 1);
    },
    Color(r, g, b, a = 1) {
      const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
      return Float32Array.of(clamp(r) / 255, clamp(g) / 255, clamp(b) / 255, a);
    },
    Color4f(r, g, b, a = 1) {
      return Float32Array.of(r, g, b, a);
    },
    parseColorString(input, map) {
      const mapped = map?.[input.trim().toLowerCase()];
      if (mapped) return mapped;
      const color = richCssColor(input, (name) => {
        if (name.includes("\0")) return null;
        const rgba = new Uint8Array(4);
        if (status(s.ys_color_named(name, rgba, rgba)) !== 1) return null;
        return {
          rgb: [
            requiredNumberAt(rgba, 0, "Skia native output"),
            requiredNumberAt(rgba, 1, "Skia native output"),
            requiredNumberAt(rgba, 2, "Skia native output"),
          ],
          opacity: requiredNumberAt(rgba, 3, "Skia native output") / 255,
        };
      });
      return kit.Color4f(color.rgb[0] / 255, color.rgb[1] / 255, color.rgb[2] / 255, color.opacity);
    },
    LTRBRect(left, top, right, bottom) {
      return Float32Array.of(left, top, right, bottom);
    },
    XYWHRect(x, y, width, height) {
      return Float32Array.of(x, y, x + width, y + height);
    },
    RRectXY(rect, rx, ry) {
      return Float32Array.of(...floats(rect, 4), rx, ry, rx, ry, rx, ry, rx, ry);
    },
    MakeSurface(width, height) {
      const h = s.ys_surface_raster(width, height);
      return h ? new Surface(h) : null;
    },
    MakeImage(info, input, stride) {
      imageInfo(info);
      const bytes = byteView(input);
      const h = s.ys_image_pixels(info.width, info.height, bytes, bytes, stride);
      return h ? new Image(h) : null;
    },
    MakeSVG(fonts, input) {
      const bytes = byteView(input);
      const h = s.ys_svg_make(handle(fonts), bytes, bytes);
      if (!h) throw new Error(`Native SVG document refused: ${error()}`);
      const document = new SvgDocument(h);
      const size = new Float32Array(2);
      status(s.ys_svg_size(h, size, size));
      const width = requiredNumberAt(size, 0, "Skia SVG size");
      const height = requiredNumberAt(size, 1, "Skia SVG size");
      document.width = width >= 0 ? width : null;
      document.height = height >= 0 ? height : null;
      return document;
    },
    fontMetrics(fonts, family, size, weight, slant) {
      if (family.includes("\0")) throw new Error("Invalid font family");
      const out = new Float32Array(3);
      status(s.ys_font_metrics(handle(fonts), family, size, weight, slant.value, out, out));
      return {
        ascent: requiredNumberAt(out, 0, "Skia native output"),
        descent: requiredNumberAt(out, 1, "Skia native output"),
        xHeight: requiredNumberAt(out, 2, "Skia native output"),
      };
    },
    MakeImageFromEncoded(input) {
      const bytes = byteView(input);
      const h = s.ys_image_decode(bytes, bytes);
      return h ? new Image(h) : null;
    },
    Path: {
      MakeFromOp: (a, b, op) => {
        const h = s.ys_path_op(handle(a), handle(b), op.value);
        return h ? new Path(h) : null;
      },
      MakeFromSVGString(text) {
        const h = s.ys_path_svg(text);
        return h ? new Path(h) : null;
      },
    },
    ColorFilter: {
      MakeLuma: () => new Resource(s.ys_filter_luma()),
      MakeBlend(value, mode, space) {
        colorSpace(space);
        const c = floats(value, 4);
        return new Resource(s.ys_filter_blend(c, c, mode.value));
      },
      MakeCompose: (outer, inner) =>
        new Resource(s.ys_filter_compose(handle(outer), handle(inner))),
      MakeMatrix(value) {
        const m = floats(value, 20);
        return new Resource(s.ys_filter_matrix(m, m));
      },
    },
    ImageFilter: {
      MakeDropShadowOnly(x, y, sx, sy, value, input) {
        const c = floats(value, 4);
        return new Resource(s.ys_filter_shadow_only(x, y, sx, sy, c, c, handle(input)));
      },
      MakeBlur(sx, sy, mode, input) {
        return new Resource(s.ys_filter_blur(sx, sy, mode.value, handle(input)));
      },
      MakeDropShadow(x, y, sx, sy, value, input) {
        const c = floats(value, 4);
        return new Resource(s.ys_filter_shadow(x, y, sx, sy, c, c, handle(input)));
      },
    },
    MaskFilter: {
      MakeBlur: (style, sigma, respect) =>
        new Resource(s.ys_mask_blur(style.value, sigma, +respect)),
    },
    PathEffect: {
      MakeCorner: (radius) => {
        const h = s.ys_corner(radius);
        return h ? new Resource(h) : null;
      },
      MakeDash(value, phase = 0) {
        const p = floats(value);
        return new Resource(s.ys_dash(p, p, phase));
      },
    },
    Shader: {
      MakeTwoPointConicalGradient(start, r0, end, r1, value, positions, mode) {
        const xy = Float32Array.of(...floats(start, 2), r0, ...floats(end, 2), r1);
        const c = colors(value),
          p = positions ? floats(positions) : emptyFloats;
        return new Resource(s.ys_gradient_conical(xy, xy, c, c, p, p, mode.value));
      },
      MakeLinearGradient(start, end, value, positions, mode, local, flags = 0, space) {
        colorSpace(space);
        const points = Float32Array.of(...floats(start, 2), ...floats(end, 2)),
          c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_linear(points, points, c, c, p, p, mode.value, m, m, flags),
        );
      },
      MakeRadialGradient(center, radius, value, positions, mode, local, flags = 0, space) {
        colorSpace(space);
        const point = floats(center, 2),
          c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_radial(
            requiredNumberAt(point, 0, "Skia native output"),
            requiredNumberAt(point, 1, "Skia native output"),
            radius,
            c,
            c,
            p,
            p,
            mode.value,
            m,
            m,
            flags,
          ),
        );
      },
      MakeSweepGradient(
        x,
        y,
        value,
        positions,
        mode,
        local,
        flags = 0,
        start = 0,
        end = 360,
        space,
      ) {
        colorSpace(space);
        const c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_sweep(x, y, c, c, p, p, mode.value, m, m, flags, start, end),
        );
      },
    },
    TypefaceFontProvider: { Make: () => new Fonts() },
    FontCollection: { Make: () => new FontCollection() },
    ParagraphBuilder: {
      MakeFromFontCollection(input, collection) {
        if (!(collection instanceof FontCollection)) throw new Error("Foreign font collection");
        if (!collection.fonts) throw new Error("Font collection has no font provider");
        return makeFromFontProvider(input, collection.fonts);
      },
      runAsync(operation, signal) {
        return paragraphLayouts.run(() => {
          live();
          return operation();
        }, signal);
      },
      MakeFromFontProvider(input, fonts) {
        if (!(input instanceof ParagraphStyle)) throw new Error("Foreign paragraph style");
        const value = input.value,
          strut = value.strutStyle,
          text = textStyle(value.textStyle ?? {});
        const values = Float64Array.from([
          +(value.disableHinting ?? false),
          +(value.applyRoundingHack ?? true),
          value.maxLines ?? -1,
          value.textAlign?.value ?? 0,
          +(strut?.strutEnabled ?? false),
          +(strut?.forceStrutHeight ?? false),
          strut?.fontSize ?? 14,
          strut?.fontStyle?.weight?.value ?? 400,
          strut?.fontStyle?.width?.value ?? 5,
          strut?.fontStyle?.slant?.value ?? 0,
          strut?.heightMultiplier ?? NaN,
          strut?.cssLineHeight ?? NaN,
          ...(value.allowEmergencyWrap !== undefined
            ? [
                +(strut?.cssMetrics ?? false),
                value.textDirection?.value ?? 1,
                +value.allowEmergencyWrap,
              ]
            : value.textDirection
              ? [+(strut?.cssMetrics ?? false), value.textDirection.value]
              : strut?.cssMetrics
                ? [1]
                : []),
        ]);
        const names = familyBytes(strut?.fontFamilies),
          ellipsis = encoder.encode(value.ellipsis ?? "");
        try {
          return new Builder(
            s.ys_builder_create(
              handle(fonts),
              text.handle,
              values,
              values,
              names,
              names,
              ellipsis,
              ellipsis,
            ),
          );
        } finally {
          text.delete();
        }
      },
    },
  };
  const makeFromFontProvider = kit.ParagraphBuilder.MakeFromFontProvider;
  function createWindow(width = 1024, height = 720, failureStage = 0): NativeSkiaWindow {
    live();
    // The native GPU-time instrument (metal.mm GpuAttribution) is opt-in:
    // `YORE_SKIA_GPU_TIME=1` in this process's environment when the window
    // is made. Off, Skia draws on the raw Metal queue and nothing is timed.
    const gpuTime =
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.YORE_SKIA_GPU_TIME === "1";
    // The persistent output texture (metal.mm MetalHost::outputMode):
    // `YORE_METAL_OUTPUT_TEXTURE=1` or `=0` when the window is made; otherwise
    // the library's build-time default.
    const outputTexture = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env?.YORE_METAL_OUTPUT_TEXTURE;
    let h = allocated(
      s.ys_host_create(
        width,
        height,
        failureStage,
        (gpuTime ? 1 : 0) | (outputTexture === "1" ? 2 : outputTexture === "0" ? 4 : 0),
      ),
    );
    // The output texture's surface, wrapped once per native handle: every
    // frame of one geometry revision hands the renderer this same object
    // (it keys its previous frame by the surface).
    let output: Surface | null = null;
    const frameInfo = new Int32Array(2);
    const fullRects = new Int32Array(4);
    let latest: NativeSkiaStatus;
    const resizeDebug =
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.YORE_NATIVE_RESIZE_DEBUG === "1";
    const resizeLog = (stage: string, detail: unknown) => {
      if (resizeDebug)
        console.error(
          "[native-resize]",
          stage,
          JSON.stringify(detail, (_key, value) =>
            value instanceof Error ? { message: value.message, stack: value.stack } : value,
          ),
        );
    };
    // Acquired frame id -> the profiled frame's start, until its GPU time arrives.
    const gpuFrameStarts = new Map<number, number>();
    // Reused by every poll (the desktop polls at least once per frame).
    const pollValues = new Float64Array(25);
    const gpuRows = new Float64Array(7 * 32);
    let geometryCallback: { ptr: number | null; close(): void } | null = null;
    let frameCallback: { ptr: number | null; close(): void } | null = null;
    const geometryFailures: unknown[] = [];
    function checkGeometryFailure() {
      if (!geometryFailures.length) return;
      const errors = geometryFailures.splice(0);
      if (errors.length === 1) throw errors[0];
      throw new AggregateError(errors, "Native text geometry queries failed");
    }
    let workerImport: {
      symbols: { ys_worker_surface_import(host: number, surface: number): number };
      close(): void;
    } | null = null;
    function assertWindow() {
      live();
      if (!h) throw new Error("Native window disposed");
      checkGeometryFailure();
    }
    const hook = (op: number, x = 0, y = 0, out = new Uint8Array(4)) => {
      assertWindow();
      status(s.ys_host_test(h, op, x, y, out, out));
      return out;
    };
    const testHooks: NativeMetalTestHooks | undefined =
      failureStage === 5
        ? Object.freeze({
            dropNextDrawable: () => void hook(1),
            failNextAcquire: () => void hook(2),
            abandonContext: () => void hook(3),
            drawablePixel: (x: number, y: number) => Array.from(hook(4, x, y)),
          })
        : undefined;
    const window: NativeSkiaWindow = {
      testHooks,
      importWorkerSurface(surface) {
        assertWindow();
        const extension = (workerImport ??= runtimeDlopen(path, {
          ys_worker_surface_import: { args: ["u32", "u32"], returns: "u32" },
        }));
        const image = extension.symbols.ys_worker_surface_import(h, surface);
        if (image) return new Image(image);
        const failure = String(s.ys_error());
        if (failure) throw new Error(failure);
        return null;
      },
      exportFile(name, bytes) {
        assertWindow();
        const encoded = encoder.encode(name);
        return status(s.ys_host_file_export(h, encoded, encoded, bytes, bytes)) === 1;
      },
      exportFiles(files) {
        assertWindow();
        const chunks: Uint8Array[] = [];
        type Entry = { name: string; size?: number; children?: Entry[] };
        function encode(files: readonly FileDragEntry[]): Entry[] {
          return files.map((file) => {
            if ("children" in file) return { name: file.name, children: encode(file.children) };
            chunks.push(file.bytes);
            return { name: file.name, size: file.bytes.length };
          });
        }
        const metadata = encoder.encode(JSON.stringify(encode(files)));
        const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return status(s.ys_host_files_export(h, metadata, metadata, bytes, bytes)) === 1;
      },
      fileExportPending() {
        assertWindow();
        return status(s.ys_host_file_export_pending(h)) === 1;
      },
      printPdf(pdf, { title, landscape, destination = "" }) {
        assertWindow();
        const name = encoder.encode(title),
          path = encoder.encode(destination);
        status(s.ys_host_print_pdf(h, pdf, pdf, name, name, path, path, landscape ? 1 : 0));
      },
      printStatus() {
        assertWindow();
        const value = status(s.ys_host_print_status(h));
        return value === 2 ? "pending" : value === 1 ? "printed" : "cancelled";
      },
      poll() {
        assertWindow();
        const v = pollValues;
        status(s.ys_host_poll(h, v, v));
        const gpuFrames: NativeGpuFrameTiming[] = [];
        for (;;) {
          const rows = gpuRows;
          const n = status(s.ys_host_gpu_frames(h, rows, rows));
          for (let i = 0; i < n; i++) {
            const timing = gpuTimingRow(rows.subarray(i * 7, i * 7 + 7));
            gpuFrames.push(timing);
            const start = gpuFrameStarts.get(timing.frame);
            if (start !== undefined) {
              gpuFrameStarts.delete(timing.frame);
              noteSkiaGpuTime(start, timing.busyMs, timing.frameMs);
            }
          }
          if (n < 32) break;
        }
        checkGeometryFailure();
        const scale =
          requiredNumberAt(v, 6, "Skia native output") > 0
            ? requiredNumberAt(v, 0, "Skia native output") /
              requiredNumberAt(v, 6, "Skia native output")
            : 1;
        const previousRevision = latest?.revision;
        latest = {
          geometry: {
            surfacePixels: {
              width: requiredNumberAt(v, 0, "Skia native output"),
              height: requiredNumberAt(v, 1, "Skia native output"),
            },
            geometry: {
              width: requiredNumberAt(v, 6, "Skia native output"),
              height: requiredNumberAt(v, 7, "Skia native output"),
              scale,
            },
          },
          revision: requiredNumberAt(v, 2, "Skia native output"),
          submitted: requiredNumberAt(v, 3, "Skia native output"),
          completed: requiredNumberAt(v, 4, "Skia native output"),
          inFlight: requiredNumberAt(v, 5, "Skia native output"),
          presentedAt: requiredNumberAt(v, 8, "Skia native output"),
          presentedFrame: requiredNumberAt(v, 9, "Skia native output"),
          nativeNow: requiredNumberAt(v, 10, "Skia native output"),
          dark: requiredNumberAt(v, 11, "Skia native output") !== 0,
          reducedMotion: requiredNumberAt(v, 12, "Skia native output") !== 0,
          hidden: requiredNumberAt(v, 13, "Skia native output") !== 0,
          focused: requiredNumberAt(v, 14, "Skia native output") !== 0,
          gpuLatencyMs: requiredNumberAt(v, 15, "Skia native output"),
          gpuFrameMs: requiredNumberAt(v, 16, "Skia native output"),
          gpuBusyMs: requiredNumberAt(v, 17, "Skia native output"),
          gpuIdleGapMs: requiredNumberAt(v, 18, "Skia native output"),
          gpuTimedFrames: requiredNumberAt(v, 22, "Skia native output"),
          gpuFrames,
          outputTexture: requiredNumberAt(v, 23, "Skia native output") !== 0,
          skippedPresents: requiredNumberAt(v, 24, "Skia native output"),
        };
        if (previousRevision !== latest.revision) resizeLog("geometry", latest);
        return latest;
      },
      events() {
        assertWindow();
        const events: NativeSkiaEvent[] = [];
        while (true) {
          const values = new Float64Array(16);
          let text = new Uint8Array(256);
          let result = status(s.ys_host_event(h, values, values, text, text));
          if (!result) break;
          if (result === 2) {
            text = new Uint8Array(requiredNumberAt(values, 12, "Skia native output"));
            result = status(s.ys_host_event(h, values, values, text, text));
          }
          if (result !== 1) throw new Error("Native event changed during transfer");
          events.push({
            values,
            text: decoder.decode(
              text.subarray(0, requiredNumberAt(values, 12, "Skia native output")),
            ),
          });
        }
        return events;
      },
      acquireFrame(expected) {
        assertWindow();
        const now = window.poll();
        if (
          expected.surfacePixels.width !== now.geometry.surfacePixels.width ||
          expected.surfacePixels.height !== now.geometry.surfacePixels.height ||
          expected.geometry.width !== now.geometry.geometry.width ||
          expected.geometry.height !== now.geometry.geometry.height ||
          expected.geometry.scale !== now.geometry.geometry.scale
        ) {
          resizeLog("acquire-mismatch", { expected, actual: now });
          throw new NativeSkiaGeometryChanged("Native frame geometry changed before acquisition");
        }
        let receipt: Resource;
        let surface: Surface;
        let bufferAge: 0 | 1;
        try {
          // A failed acquire answers 0 and leaves `frameInfo` as the frame
          // before wrote it: nothing it says is this frame's, so the handle
          // is checked (and the native error thrown) before the info is read.
          const frameHandle = allocated(s.ys_frame_acquire(h, now.revision, frameInfo, frameInfo));
          bufferAge = frameInfo[0] === 1 ? 1 : 0;
          const outputHandle = frameInfo[1]!;
          if (!outputHandle) {
            // The direct path draws on the frame receipt itself.
            surface = new Surface(frameHandle);
            receipt = surface;
          } else {
            receipt = new Resource(frameHandle);
            try {
              // A new handle: a new texture (a geometry revision) or a new
              // handle over it. The old one is the host's no longer.
              if (output?.handle !== outputHandle) {
                output?.dispose();
                output = null;
                output = new Surface(outputHandle);
              }
            } catch (error) {
              receipt.delete();
              throw error;
            }
            surface = output;
          }
          // The profiled frame this one belongs to, for its GPU time later.
          const start = currentSkiaFrameStart();
          if (start !== undefined) {
            if (gpuFrameStarts.size >= 64) gpuFrameStarts.clear();
            gpuFrameStarts.set(receipt.handle, start);
          }
        } catch (error) {
          resizeLog("acquire-failed", { status: now, error });
          if (isDeviceLost(error)) throw new NativeSkiaDeviceLost(error.message, { cause: error });
          if (isAcquireGeometryFailure(error))
            throw new NativeSkiaGeometryChanged(error.message, { cause: error });
          throw error;
        }
        const id = receipt.handle;
        let released = false;
        return Object.freeze({
          id,
          surface,
          bufferAge,
          present(damage: OutputDamage = FULL_DAMAGE) {
            if (released) throw new Error("Frame released");
            let rects = fullRects,
              count = -1;
            if (damage.kind === "rects") {
              count = damage.rects.length;
              rects = new Int32Array(Math.max(1, count) * 4);
              damage.rects.forEach((r, i) =>
                rects.set(
                  [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)],
                  i * 4,
                ),
              );
            }
            try {
              return status(s.ys_frame_present(id, rects, rects, count)) === 1;
            } catch (error) {
              resizeLog("present-failed", { frame: id, acquired: now, error });
              if (isDeviceLost(error))
                throw new NativeSkiaDeviceLost(error.message, { cause: error });
              if (isPresentGeometryFailure(error) && window.poll().revision !== now.revision)
                throw new NativeSkiaGeometryChanged(error.message, { cause: error });
              throw error;
            }
          },
          release() {
            if (released) return;
            // The direct path's surface is the receipt; the output texture's
            // surface outlives the frame.
            if (receipt === surface) surface.dispose();
            else receipt.delete();
            released = true;
          },
        });
      },
      resize(w, height) {
        assertWindow();
        status(s.ys_host_resize(h, w, height));
      },
      windowInfo() {
        assertWindow();
        const result = new Float64Array(3);
        status(s.ys_host_window_info(h, result, result));
        return {
          id: requiredNumberAt(result, 0, "Skia native output"),
          left: requiredNumberAt(result, 1, "Skia native output"),
          top: requiredNumberAt(result, 2, "Skia native output"),
        };
      },
      textInput(rect, active = rect !== null) {
        assertWindow();
        const values = new Float64Array(rect ? [rect.left, rect.top, rect.width, rect.height] : []);
        status(s.ys_host_text_input(h, active ? 1 : 0, values, values));
      },
      textInputActive() {
        assertWindow();
        return status(s.ys_host_text_input_active(h)) !== 0;
      },
      accessibilityTree(json) {
        assertWindow();
        const bytes = encoder.encode(json);
        status(s.ys_host_accessibility_tree(h, bytes, bytes));
        checkGeometryFailure();
      },
      accessibilityTreeFrames(frame) {
        assertWindow();
        const next = frame
          ? new RuntimeCallback(
              (root: number, widget: number, pointer: number) => {
                try {
                  const rect = frame(root, widget);
                  if (!rect) return 0;
                  const values = [rect.left, rect.top, rect.width, rect.height];
                  if (!values.every(Number.isFinite) || rect.width < 0 || rect.height < 0)
                    throw new Error("Invalid accessible frame");
                  new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set(values);
                  return 1;
                } catch (error) {
                  // Exceptions cannot unwind through AppKit; surface it on the
                  // next host boundary.
                  geometryFailures.push(error);
                  return -1;
                }
              },
              { args: ["f64", "f64", "ptr"], returns: "i32" },
            )
          : null;
        try {
          status(s.ys_host_accessibility_frames(h, next?.ptr ?? null));
        } catch (error) {
          next?.close();
          throw error;
        }
        frameCallback?.close();
        frameCallback = next;
      },
      textAccessibility(snapshot) {
        assertWindow();
        const bytes = encoder.encode(snapshot ? JSON.stringify(snapshot) : "");
        status(s.ys_host_text_accessibility(h, bytes, bytes));
        checkGeometryFailure();
      },
      textAccessibilityGeometry(query, hit) {
        assertWindow();
        const next =
          query || hit
            ? new RuntimeCallback(
                (
                  kind: number,
                  token: number,
                  revision: number,
                  start: number,
                  end: number,
                  pointer: number,
                ) => {
                  try {
                    if (kind === 1) {
                      const range = hit?.(token, revision, start, end);
                      if (!range) return 0;
                      if (
                        !Number.isSafeInteger(range.start) ||
                        !Number.isSafeInteger(range.end) ||
                        range.start < 0 ||
                        range.end < range.start
                      )
                        throw new Error("Invalid native text hit range");
                      new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set([
                        range.start,
                        range.end,
                        0,
                        0,
                      ]);
                      return 1;
                    }
                    if (kind !== 0) return 0;
                    const rect = query?.(token, revision, start, end);
                    if (!rect) return 0;
                    const values = [rect.left, rect.top, rect.width, rect.height];
                    if (!values.every(Number.isFinite) || rect.width < 0 || rect.height < 0)
                      throw new Error("Invalid native text geometry");
                    new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set(values);
                    return 1;
                  } catch (error) {
                    // Exceptions cannot unwind through AppKit. Surface the exact
                    // failure on the next host boundary, including thrown undefined.
                    geometryFailures.push(error);
                    return -1;
                  }
                },
                { args: ["f64", "f64", "f64", "f64", "f64", "ptr"], returns: "i32" },
              )
            : null;
        try {
          status(s.ys_host_text_geometry(h, next?.ptr ?? null));
        } catch (error) {
          next?.close();
          throw error;
        }
        geometryCallback?.close();
        geometryCallback = next;
      },
      readClipboardText() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return decoder.decode(bytes);
        } finally {
          data.delete();
        }
      },
      writeClipboardText(text) {
        assertWindow();
        if (text.includes("\0")) throw new Error("Clipboard text contains NUL");
        const bytes = encoder.encode(text + "\0");
        return status(s.ys_host_clipboard_write(h, bytes, bytes)) === 1;
      },
      readClipboardImage() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read_png(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return bytes;
        } finally {
          data.delete();
        }
      },
      writeClipboardImage(png) {
        assertWindow();
        return status(s.ys_host_clipboard_write_png(h, png, png)) === 1;
      },
      readClipboardHtml() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read_html(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return decoder.decode(bytes);
        } finally {
          data.delete();
        }
      },
      writeClipboardRich(text, html) {
        assertWindow();
        if (text.includes("\0") || html.includes("\0"))
          throw new Error("Clipboard content contains NUL");
        const plain = encoder.encode(text + "\0"),
          markup = encoder.encode(html + "\0");
        return status(s.ys_host_clipboard_write_rich(h, plain, plain, markup, markup)) === 1;
      },
      capture(value) {
        assertWindow();
        status(s.ys_host_capture(h, +value));
      },
      relativeMouse(value) {
        assertWindow();
        status(s.ys_host_relative_mouse(h, +value));
      },
      dispose() {
        if (!h) return;
        // The output texture's handle holds the host: release it first.
        output?.dispose();
        output = null;
        status(s.ys_host_close(h));
        h = 0;
        windows.delete(window);
        workerImport?.close();
        workerImport = null;
        geometryCallback?.close();
        geometryCallback = null;
        frameCallback?.close();
        frameCallback = null;
        checkGeometryFailure();
      },
    };
    windows.add(window);
    try {
      window.poll();
      return window;
    } catch (initializationError) {
      try {
        window.dispose();
      } catch (cleanupError) {
        throw new AggregateError(
          [initializationError, cleanupError],
          "Native window initialization and rollback failed",
        );
      }
      throw initializationError;
    }
  }
  const effects: SkiaEffectMeshBackend = {
    program(vertex, fragment) {
      if (vertex.includes("\0") || fragment.includes("\0"))
        throw new Error("Effect program contains NUL");
      return new Resource(s.ys_effect_program(vertex, fragment));
    },
    buffer(canvas, vertices) {
      return new Resource(s.ys_effect_buffer(handle(canvas), vertices, vertices));
    },
    draw(canvas, program, buffer, parameters, image, noise, additive) {
      status(
        s.ys_effect_draw(
          handle(canvas),
          handle(program),
          handle(buffer),
          parameters,
          parameters,
          handle(image),
          handle(noise),
          +additive,
        ),
      );
    },
  };
  return {
    kit,
    effects,
    createWindow,
    /** Replays GpuAttribution (metal.mm) over a scripted arrival order, for
     * tests: `["span", created, start, end]` or `["frame", id, markerStart,
     * markerEnd, presentStart, presentEnd, flushed, committed]`, seconds. */
    gpuTimeReplay(
      events: readonly (
        | readonly ["span", number, number, number]
        | readonly ["frame", number, number, number, number, number, number, number]
      )[],
    ): NativeGpuFrameTiming[] {
      const input = new Float64Array(events.length * 8);
      events.forEach((event, i) => {
        input.set([event[0] === "span" ? 0 : 1, ...(event.slice(1) as number[])], i * 8);
      });
      const out = new Float64Array(Math.max(1, events.length) * 7);
      const n = status(s.ys_gpu_time_replay(input, input, events.length, out, out));
      return Array.from({ length: n }, (_, i) => gpuTimingRow(out.subarray(i * 7, i * 7 + 7)));
    },
    get resources() {
      return resources.size;
    },
    get resourceKinds(): Record<string, number> {
      const counts: Record<string, number> = {};
      for (const resource of resources) {
        const kind = resource.constructor.name;
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
      return counts;
    },
    dispose() {
      if (disposed) return;
      const errors: unknown[] = [];
      for (const resource of resources)
        try {
          resource.delete();
        } catch (error) {
          errors.push(error);
        }
      for (const window of windows)
        try {
          window.dispose();
        } catch (error) {
          errors.push(error);
        }
      if (errors.length) throw new AggregateError(errors, "Native Skia cleanup failed");
      disposed = true;
    },
  };
}
