import { z } from "zod";
export const geckoPointerSchema = z.looseObject({
  version: z.union([z.string(), z.number()]),
  image: z.looseObject({ url: z.string(), bytes: z.number(), sha256: z.string() }),
});
export const geckoPointSchema = z.looseObject({ x: z.number(), y: z.number() });
export const geckoSizeSchema = z.looseObject({ width: z.number(), height: z.number() });
export const geckoRectSchema = z.looseObject({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  left: z.number(),
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
});
export const geckoDiscSchema = z.looseObject({
  version: z.union([z.number(), z.string()]),
  size: z.number(),
});
export const geckoGuestSchema = z.looseObject({
  checks: z.array(
    z.looseObject({
      name: z.string(),
      ok: z.boolean(),
      detail: z.unknown().optional(),
      error: z.unknown().optional(),
    }),
  ),
});
export const geckoEnvironmentSchema = z.looseObject({
  userAgent: z.string(),
  jitDisabled: z.boolean(),
  gpu: z.boolean(),
});
