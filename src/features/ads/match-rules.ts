import { HEADER_APP_VERSION, parseAppVersion } from "../versions/app-version";
import { ApiError } from "../../http/errors";
import type { SsoVerifier } from "../../http/sso-auth";
import { SegmentRepository } from "../segments/repository";
import { SegmentMemberStore } from "../segments/member-store";
import { matchesMembers } from "../segments/schema";
import type { MatchRuleKind, SegmentRule } from "./match-rules-schema";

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

// Segment membership lives in KV. Defer only that rule and reject unknown kinds.
const conditions = {
  appVersion: appVersionCondition,
  segment: "1",
} satisfies Record<MatchRuleKind, string>;

export const deliveryRulesCondition = `NOT EXISTS (
  SELECT 1 FROM json_each(p.match_rules) AS rule
  WHERE (CASE WHEN rule.type = 'object' THEN CASE rule.key
    ${Object.entries(conditions).map(([key, condition]) => `WHEN '${key}' THEN (${condition})`).join("\n")}
  END END) IS NOT TRUE
)`;

export function deliveryRuleBindings(headers: Headers) {
  const version = parseAppVersion(headers.get(HEADER_APP_VERSION) ?? undefined);
  return [version === null ? null : JSON.stringify(version.split(".").map(Number))];
}

type Match = (rule: SegmentRule) => boolean;
const anonymous: Match = rule => rule.operator === "notIn";
const unavailable: Match = () => false;
const snapshotConcurrency = 4;

export async function segmentMatcher(
  rules: SegmentRule[], request: Request, appId: string, env: Env, verify: SsoVerifier,
): Promise<Match> {
  if (!rules.length || !request.headers.has("Authorization")) return anonymous;
  let userId: string;
  try {
    userId = (await verify(request, env.SSO_ISSUER, appId)).userId;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return anonymous;
    if (error instanceof ApiError && error.status === 503) return unavailable;
    throw error;
  }
  if (!env.API_PLATFORM_KV) return unavailable;
  const ids = [...new Set(rules.flatMap(rule => rule.segmentIds))];
  const repo = new SegmentRepository(env.API_PLATFORM_DB);
  const rows = await repo.getMany(ids).catch(() => null);
  if (!rows) return unavailable;
  const store = new SegmentMemberStore(env.API_PLATFORM_KV);
  const membership = new Map<string, boolean>();
  // Retain only membership decisions, not the lists. A missing result is unknown.
  for (let i = 0; i < rows.length; i += snapshotConcurrency) {
    await Promise.all(rows.slice(i, i + snapshotConcurrency).map(async ({ id, snapshotKey }) => {
      try {
        const members = await store.read(id, snapshotKey);
        membership.set(id, matchesMembers(members, { sso_id: userId }));
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 503)) throw error;
      }
    }));
  }
  return ({ segmentIds, operator }) => {
    if (segmentIds.some(id => membership.get(id))) return operator === "in";
    return operator === "notIn" && segmentIds.every(id => membership.has(id));
  };
}
