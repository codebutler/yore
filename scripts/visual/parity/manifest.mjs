import { z } from "zod";

export const parityRectSchema = z.looseObject({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
export const paritySceneSpecSchema = z.looseObject({
  name: z.string(),
  mode: z.enum(["window", "desktop"]),
  app: z.string().optional(),
  volatile: z.boolean().optional(),
});
export const parityWindowSchema = z.looseObject({
  key: z.string(),
  title: z.string(),
  app: z.string().nullable(),
  frame: parityRectSchema,
  occluded: z.boolean(),
  file: z.string().optional(),
  suspect: z.boolean().optional(),
  deviceRect: parityRectSchema.optional(),
});
export const paritySceneSchema = z
  .looseObject({
    name: z.string(),
    mode: z.enum(["window", "desktop"]).optional(),
    status: z.string(),
    windows: z.array(parityWindowSchema),
    volatile: z.boolean().optional(),
    error: z.string().optional(),
    desktop: z.string().optional(),
    pageErrors: z.array(z.string()).optional(),
    refusal: z
      .looseObject({
        widget: z.string().optional(),
        required: z.string().optional(),
        message: z.string().optional(),
      })
      .optional(),
  })
  .refine((scene) => scene.status !== "ok" || scene.mode !== undefined, {
    path: ["mode"],
    message: "A successful scene requires its capture mode",
  });

export const parityManifestSchema = z.looseObject({
  schemaVersion: z.number(),
  renderer: z.string(),
  backend: z.string(),
  viewport: z.looseObject({ width: z.number(), height: z.number() }),
  scale: z.number().nullable(),
  scenes: z.record(z.string(), paritySceneSchema.optional()),
});
