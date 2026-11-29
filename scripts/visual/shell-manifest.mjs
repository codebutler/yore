import { z } from "zod";

/** Capture geometry is finite and CSS values are strings. Unknown metadata is retained. */
export const shellSurfaceSchema = z.looseObject({
  count: z.number(),
  boxes: z.array(
    z.looseObject({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
      styles: z.record(z.string(), z.string().optional()),
    }),
  ),
});

export const shellManifestSchema = z.looseObject({
  scenes: z
    .record(
      z.string(),
      z
        .looseObject({
          pixelCompare: z.boolean().optional(),
          surfaces: z.record(z.string(), shellSurfaceSchema.optional()).optional(),
        })
        .optional(),
    )
    .optional(),
  apps: z
    .record(
      z.string(),
      z
        .looseObject({
          kind: z.string(),
          status: z.string(),
        })
        .optional(),
    )
    .optional(),
});
