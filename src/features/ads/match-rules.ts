import { HEADER_APP_VERSION, parseAppVersion } from "../versions/app-version";
import type { MatchRuleKind } from "./match-rules-schema";

const versionTuple = (json: string) =>
  `(${[0, 1, 2].map((i) => `json_extract(${json}, '$[${i}]')`).join(", ")})`;

const appVersionCondition = `
  SELECT CASE rule.value ->> '$.operator'
    WHEN '>'  THEN ${versionTuple("requested")} >  ${versionTuple("target")}
    WHEN '<'  THEN ${versionTuple("requested")} <  ${versionTuple("target")}
    WHEN '>=' THEN ${versionTuple("requested")} >= ${versionTuple("target")}
    WHEN '<=' THEN ${versionTuple("requested")} <= ${versionTuple("target")}
    WHEN '==' THEN ${versionTuple("requested")} =  ${versionTuple("target")}
  END
  FROM (SELECT ? AS requested, '[' || replace(rule.value ->> '$.version', '.', ',') || ']' AS target)
  WHERE requested IS NOT NULL AND json_valid(target)
`;

const deliveryRules = {
  appVersion: {
    condition: appVersionCondition,
    bind(headers: Headers) {
      const version = parseAppVersion(headers.get(HEADER_APP_VERSION) ?? undefined);
      return version === null ? null : JSON.stringify(version.split(".").map(Number));
    },
  },
} satisfies Record<MatchRuleKind, {
  condition: string;
  bind: (headers: Headers) => string | null;
}>;

// Evaluate every configured rule before applying the slot's item limit.
export const deliveryRulesCondition = `NOT EXISTS (
  SELECT 1 FROM json_each(p.match_rules) AS rule
  WHERE (CASE WHEN rule.type = 'object' THEN CASE rule.key
    ${Object.entries(deliveryRules).map(([key, { condition }]) => `WHEN '${key}' THEN (${condition})`).join("\n")}
  END END) IS NOT TRUE
)`;

export const deliveryRuleBindings = (headers: Headers) =>
  Object.values(deliveryRules).map((rule) => rule.bind(headers));
