import { z } from "zod";

const rect = z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() });
const tile = z.object({
  label: z.string().nullable(),
  path: z.string(),
  selected: z.boolean(),
  imageLoaded: z.boolean().nullable(),
  rect,
});
// agent-browser JSON is an external boundary, even when our own fixture produced it.
export const browserStateSchema = z.discriminatedUnion("mounted", [
  z.object({ mounted: z.literal(false), visible: z.literal(false), tiles: z.array(tile) }),
  z.object({
    mounted: z.literal(true),
    visible: z.boolean(),
    frame: rect,
    content: rect,
    search: z.string(),
    status: z.string(),
    sidebar: z.array(
      z.object({
        label: z.string().nullable().optional(),
        count: z.number(),
        selected: z.boolean(),
        rect,
      }),
    ),
    grid: rect.extend({ scrollTop: z.number(), scrollHeight: z.number() }).nullable(),
    tiles: z.array(tile),
    font: z.string(),
    fonts: z.array(z.string()),
    assetsRequested: z.array(z.string()),
  }),
]);
export const restoreSchema = z.object({
  minimizeRestore: z.object({ sameInstance: z.boolean(), sameProcess: z.boolean() }),
});
export const closeSchema = z.object({
  processGone: z.boolean(),
  signalAborted: z.boolean(),
  windows: z.number(),
});
export const reopenSchema = z.object({ freshInstance: z.boolean(), freshProcess: z.boolean() });
