import { z } from "zod";
import { versionNumberSchema } from "../versions/schema";

export const comparisonOperatorSchema = z.enum([">", "<", ">=", "<=", "=="]);
const ruleSchemas = {
  appVersion: z.strictObject({
    operator: comparisonOperatorSchema,
    version: versionNumberSchema,
  }),
};

export const matchRulesCreateSchema = z.strictObject(ruleSchemas).partial();
export const matchRulesPatchSchema = z.strictObject({
  appVersion: ruleSchemas.appVersion.nullable().optional(),
});
export const matchRulesSchema = z.looseObject(ruleSchemas).partial();

export type AppVersionRule = z.infer<typeof ruleSchemas.appVersion>;
export type MatchRuleKind = keyof typeof ruleSchemas;
export type MatchRules = z.infer<typeof matchRulesSchema>;
export type MatchRulesPatch = z.infer<typeof matchRulesPatchSchema>;

export function patchMatchRules(current: MatchRules, changes: MatchRulesPatch): MatchRules {
  const next = { ...current };
  for (const [key, rule] of Object.entries(changes)) {
    if (rule === null) delete next[key];
    else next[key] = rule;
  }
  return next;
}
