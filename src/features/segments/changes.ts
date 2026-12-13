import { MEMBER_FIELDS, type Members, type SegmentInput, type VersionChange } from "./schema";

export function memberCounts(members: Members) {
  return { student_name: members.student_name.length, student_id: members.student_id.length, sso_id: members.sso_id.length };
}

export function summarizeChange(before: SegmentInput, after: SegmentInput): VersionChange {
  const added = memberCounts(after.members), removed = memberCounts(before.members);
  for (const field of MEMBER_FIELDS) {
    const previous = new Set(before.members[field]);
    for (const value of after.members[field]) {
      if (previous.has(value)) {
        added[field]--;
        removed[field]--;
      }
    }
  }
  return { renamed: before.name !== after.name, added, removed };
}
