import { ApiError } from "../../../http/errors";
import { matchesMembers, type SegmentReader } from "../../segments/schema";
import type { Patch } from "./schema";

// The repository returns one baseline in descending sequence order.
export async function resolvePatch(rows: Patch[], userId?: string, segments?: SegmentReader) {
  const revoked = rows.filter(p => p.status === "revoked").map(p => p.sequence);
  const active = rows.filter(p => p.status === "active");
  const matched = new Set<string>();
  if (userId) {
    const ids = active.flatMap(p => p.segmentIds);
    if (ids.length) {
      if (!segments) throw new ApiError("人群存储尚未配置", 503);
      for (const segment of await segments.load(ids)) {
        if (matchesMembers(segment.members, { sso_id: userId })) matched.add(segment.id);
      }
    }
  }
  const found = active.find(p => p.releaseType === "full" || (p.releaseType === "gray" && p.segmentIds.some(id => matched.has(id))));
  const patch = found ? { sequence: found.sequence, sha256: found.sha256, size: found.size, mode: found.mode } : null;
  return { revoked, patch };
}
