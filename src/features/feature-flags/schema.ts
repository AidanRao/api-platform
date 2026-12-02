import { z } from "zod";

import { BUSINESS_KEY_PATTERN } from "../../infrastructure/business-key";
import { segmentIdsSchema } from "../segments/schema";

export const featureKeySchema = z.string()
  .min(1, "请输入功能 key")
  .max(64, "功能 key 最多 64 个字符")
  .regex(BUSINESS_KEY_PATTERN, "功能 key 只能使用小写字母、数字及作为分隔符的短横线或下划线");

const fieldsSchema = z.strictObject({
  mode: z.enum(["gray", "full"]),
  segmentIds: segmentIdsSchema,
}).superRefine(({ mode, segmentIds }, context) => {
  if (mode === "gray" && segmentIds.length === 0) {
    context.addIssue({ code: "custom", path: ["segmentIds"], message: "请至少选择一个灰度人群" });
  }
  if (mode === "full" && segmentIds.length > 0) {
    context.addIssue({ code: "custom", path: ["segmentIds"], message: "全量功能不关联灰度人群" });
  }
});

const revision = z.uuid();
export const createFlagSchema = fieldsSchema.safeExtend({ key: featureKeySchema });
export const updateFlagSchema = fieldsSchema.safeExtend({ revision });
export const deleteFlagSchema = z.strictObject({ revision });
export const featureFlagSchema = createFlagSchema.safeExtend({ revision });
export const featureFlagPageSchema = z.object({
  items: z.array(featureFlagSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});

export type FeatureFlagFields = z.infer<typeof fieldsSchema>;
export type CreateFlag = z.infer<typeof createFlagSchema>;
export type FeatureFlag = z.infer<typeof featureFlagSchema>;
