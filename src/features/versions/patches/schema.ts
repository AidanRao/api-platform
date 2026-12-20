import { z } from "zod";
import { segmentIdsSchema } from "../../segments/schema";
import { baselineIdSchema, releaseTypeSchema, versionNumberSchema } from "../schema";

export const maxSequence = 999999999;
export const sequenceSchema = z.number().int().positive().max(maxSequence);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
export const reservationSchema = z.strictObject({ version: versionNumberSchema, commit });
export const registrationSchema = z.strictObject({
  baselineId: baselineIdSchema, sequence: sequenceSchema, commit,
  sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().positive().max(64 * 1024 * 1024),
});
const mode = z.enum(["silent", "prompt"]);
const revision = z.number().int().positive();
export const changeSchema = z.union([
  z.strictObject({ revision, status: z.literal("active"), releaseType: z.literal("gray"), mode,
    segmentIds: segmentIdsSchema.refine(ids => ids.length > 0, "请选择灰度人群") }),
  z.strictObject({ revision, status: z.literal("active"), releaseType: z.literal("full"), mode }),
  z.strictObject({ revision, status: z.enum(["inactive", "revoked"]) }),
]);
export const patchSchema = registrationSchema.omit({ commit: true }).extend({
  status: z.enum(["inactive", "active", "revoked"]), releaseType: releaseTypeSchema, mode, revision,
  segmentIds: segmentIdsSchema, createdAt: z.string(), updatedAt: z.string(),
});
export const pageSchema = z.object({ items: z.array(patchSchema), total: z.number().int() });
export type Patch = z.infer<typeof patchSchema>;
export type Registration = z.infer<typeof registrationSchema>;
export type Change = z.infer<typeof changeSchema>;
