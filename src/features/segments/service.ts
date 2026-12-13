import { memberCounts, summarizeChange } from "./changes";
import { ApiError } from "../../http/errors";
import { generatePublicId } from "../../infrastructure/public-id";
import { SegmentRepository } from "./repository";
import { SegmentMemberStore } from "./member-store";
import { emptyMembers, MEMBER_FIELDS, versionSummarySchema, versionDetailSchema, type VersionChange, type VersionSummary, type StoredVersion } from "./schema";
import type { Segment, SegmentInput, SegmentReader, StoredSegment } from "./schema";

export class SegmentService implements SegmentReader {
  constructor(readonly repo: SegmentRepository, private readonly store: SegmentMemberStore, private readonly now: () => Date) {}
  private async resolve({ snapshotKey, ...summary }: StoredSegment): Promise<Segment> {
    return { ...summary, members: await this.store.read(summary.id, snapshotKey) };
  }
  async load(ids: readonly string[]): Promise<Segment[]> {
    const unique = [...new Set(ids)].sort(), rows = await this.repo.getMany(unique);
    if (rows.length !== unique.length) throw new ApiError("引用的人群不存在，请刷新配置", 503);
    return Promise.all(rows.map((r) => this.resolve(r)));
  }
  async get(id: string) {
    const row = await this.repo.get(id);
    if (!row) throw new ApiError("人群不存在", 404);
    return this.resolve(row);
  }
  async create(input: SegmentInput) {
    const date = this.now(), id = generatePublicId("SEGM", date, "Asia/Shanghai"), timestamp = date.toISOString();
    const key = await this.store.write(id, input.members);
    if (!await this.repo.create(id, input.name, key, input.members, timestamp)) {
      await this.store.release([key]);
      throw new ApiError("人群 ID 冲突，请重试", 409);
    }
    return { id, name: input.name, members: input.members, counts: memberCounts(input.members), revision: 1, createdAt: timestamp, updatedAt: timestamp };
  }
  private async record(id: string) {
    const record = await this.repo.getWithHistory(id);
    if (!record) throw new ApiError("人群不存在", 404);
    if (record.current.revision === 1) {
      record.current.change = { renamed: false, added: record.current.counts, removed: memberCounts(emptyMembers()) };
    }
    return record;
  }
  private checkRevision(actual: number, expected: number) {
    if (actual !== expected) throw new ApiError("人群已被修改，请刷新核对后重试", 409);
  }
  async versions(id: string) {
    const { current, history } = await this.record(id);
    const entries = [current, ...history];
    const summaries: VersionSummary[] = [];
    // For legacy revisions, walk adjacent pairs oldest first and reuse the last snapshot.
    let cached: { key: string; members: SegmentInput["members"] } | undefined;
    const read = async (key: string) => {
      if (cached?.key !== key) cached = { key, members: await this.store.read(id, key) };
      return cached.members;
    };
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!, previous = entries[index + 1];
      let change = entry.change;
      if (!change && entry.revision === 1) {
        change = { renamed: false, added: memberCounts(await read(entry.snapshotKey)), removed: memberCounts(emptyMembers()) };
      } else if (!change && previous?.revision === entry.revision - 1) {
        const before = await read(previous.snapshotKey);
        change = summarizeChange({ name: previous.name, members: before }, { name: entry.name, members: await read(entry.snapshotKey) });
      }
      summaries.push(versionSummarySchema.parse({ ...entry, change: change ?? null }));
    }
    return summaries.reverse();
  }
  private findVersion(entries: StoredVersion[], revision: number) {
    const entry = entries.find((version) => version.revision === revision);
    if (!entry) throw new ApiError("此版本已不在保留范围内", 404);
    return entry;
  }
  async version(id: string, revision: number) {
    const { current, history } = await this.record(id);
    const entry = this.findVersion([current, ...history], revision);
    return versionDetailSchema.parse({ ...entry, members: await this.store.read(id, entry.snapshotKey) });
  }
  async restore(id: string, revision: number, target: number) {
    const { current, history } = await this.record(id);
    this.checkRevision(current.revision, revision);
    if (target === revision) throw new ApiError("请选择历史版本", 400);
    const entry = this.findVersion(history, target);
    const members = await this.store.read(id, entry.snapshotKey);
    const before = current.snapshotKey === entry.snapshotKey ? members : await this.store.read(id, current.snapshotKey);
    const input = { name: entry.name, members };
    return this.commit(current, history, input, entry.snapshotKey, summarizeChange({ name: current.name, members: before }, input));
  }
  async update(id: string, revision: number, input: SegmentInput) {
    const { current, history } = await this.record(id);
    this.checkRevision(current.revision, revision);
    const before = await this.store.read(id, current.snapshotKey);
    const change = summarizeChange({ name: current.name, members: before }, input);
    const sameMembers = MEMBER_FIELDS.every((field) => !change.added[field] && !change.removed[field]);
    const key = sameMembers ? current.snapshotKey : await this.store.write(id, input.members);
    return this.commit(current, history, input, key, change);
  }
  private async commit(current: StoredSegment & { change?: VersionChange }, history: StoredVersion[], input: SegmentInput, key: string, change: VersionChange): Promise<Segment> {
    const updatedAt = this.now().toISOString();
    const committed = await this.repo.update(current, history, input.name, key, input.members, updatedAt, change);
    if (!committed) {
      if (key !== current.snapshotKey && !history.some((entry) => entry.snapshotKey === key)) await this.store.release([key]);
      throw new ApiError("人群已被修改，请刷新核对后重试", 409);
    }
    return { id: current.id, ...input, counts: memberCounts(input.members), revision: current.revision + 1, createdAt: current.createdAt, updatedAt };
  }
  async delete(id: string, revision: number) {
    const { current, history } = await this.record(id);
    if (!await this.repo.delete(id, revision))
      throw new ApiError("无法删除：人群被引用或记录已变化", 409);
    await this.store.release([current.snapshotKey, ...history.map((entry) => entry.snapshotKey)]);
  }

}
export function createSegmentService(db: D1Database, kv: KVNamespace, now: () => Date) {
  return new SegmentService(new SegmentRepository(db), new SegmentMemberStore(kv), now);
}
