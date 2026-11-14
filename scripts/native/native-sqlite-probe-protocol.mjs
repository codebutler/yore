import { z } from "zod";

// The fresh-process durability probe and its child exchange JSON lines. These
// schemas describe the evidence emitted by native-sqlite-user-fs-child.mjs.
export const configurationSchema = z.object({
  mode: z.string(),
  rootDirectory: z.string().startsWith("/"),
  versionId: z.number().optional(),
  path: z.string().optional(),
  body: z.string().optional(),
});
const bytes = z.object({ type: z.string(), bytes: z.array(z.number().int().min(0).max(255)) });
export const recordSchema = z.object({
  id: z.string(),
  path: z.string().nullable(),
  body: z.unknown(),
  type: z.string(),
  mime: z.string().nullable(),
  parts: z.array(bytes),
  forks: z.record(z.string(), bytes),
});
const version = z.looseObject({ vid: z.number() });
const checks = z.object({
  integrityCheck: z.array(z.unknown()),
  foreignKeyCheck: z.array(z.unknown()),
});
export const messageSchema = z.looseObject({
  type: z.string(),
  pid: z.number().int(),
  mode: configurationSchema.shape.mode,
  rootDirectory: z.string(),
});
export const messageSchemas = {
  ready: messageSchema.extend({ type: z.literal("ready") }),
  closed: messageSchema.extend({
    type: z.literal("closed"),
    record: recordSchema,
    versions: z.array(version),
  }),
  reopened: messageSchema.extend({
    type: z.literal("reopened-restored"),
    beforeRestore: recordSchema,
    prior: version.extend({ snapshot: recordSchema }).nullable(),
    restored: recordSchema,
    versionsBefore: z.array(version),
    versionsAfter: z.array(version),
    checks,
  }),
  committed: messageSchema.extend({ type: z.literal("committed"), record: recordSchema }),
  armed: messageSchema.extend({
    type: z.literal("armed-uncommitted"),
    id: z.string(),
    path: z.string(),
  }),
  verified: messageSchema.extend({
    type: z.literal("verified"),
    record: recordSchema.nullable(),
    checks,
  }),
  isolated: messageSchema.extend({
    type: z.literal("isolated-written"),
    record: recordSchema,
    checks,
  }),
};
