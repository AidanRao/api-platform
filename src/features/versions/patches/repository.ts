import { ApiError } from "../../../http/errors";
import type { PageQuery } from "../schema";
import { maxSequence, type Patch, type Registration, type Change } from "./schema";

const columns = `baseline_id AS baselineId, sequence, sha256, size,
  status, release_type AS releaseType, mode, segment_ids AS segmentIds, revision, created_at AS createdAt, updated_at AS updatedAt`;
type Row = Omit<Patch, "segmentIds"> & { segmentIds: string };
const decode = (row: Row): Patch => ({ ...row, segmentIds: JSON.parse(row.segmentIds) as string[] });

export class PatchRepository {
  private readonly db: D1DatabaseSession;
  constructor(db: D1Database, private readonly app: string) { this.db = db.withSession("first-primary"); }

  async baselineFor(version: string) {
    const id = await this.db.prepare("SELECT baseline_id FROM app_versions WHERE app_id=? AND version=?")
      .bind(this.app, version).first<string>("baseline_id");
    if (!id) throw new ApiError("版本不存在或未绑定补丁基线", 404);
    return id;
  }

  async reserve(version: string, commit: string, now: string) {
    // Allocate in the INSERT itself. The unique commit key makes retries reuse the original sequence.
    const [, lookup] = await this.db.batch<{ baselineId: string; sequence: number | null }>([
      this.db.prepare(`INSERT INTO app_patches
        (app_id, baseline_id, sequence, commit_sha, status, release_type, mode, segment_ids, revision, created_at, updated_at)
        SELECT v.app_id, v.baseline_id, COALESCE(MAX(p.sequence), 0) + 1, ?, 'inactive', 'gray', 'silent', '[]', 1, ?, ?
        FROM app_versions v LEFT JOIN app_patches p ON p.app_id=v.app_id AND p.baseline_id=v.baseline_id
        WHERE v.app_id=? AND v.version=? AND v.baseline_id IS NOT NULL
        GROUP BY v.app_id, v.baseline_id HAVING COALESCE(MAX(p.sequence), 0) < ?
        ON CONFLICT(app_id, baseline_id, commit_sha) DO NOTHING`)
        .bind(commit, now, now, this.app, version, maxSequence),
      this.db.prepare(`SELECT v.baseline_id AS baselineId, p.sequence
        FROM app_versions v LEFT JOIN app_patches p
          ON p.app_id=v.app_id AND p.baseline_id=v.baseline_id AND p.commit_sha=?
        WHERE v.app_id=? AND v.version=? AND v.baseline_id IS NOT NULL`).bind(commit, this.app, version),
    ]);
    const row = lookup!.results[0];
    if (!row) throw new ApiError("版本不存在或未绑定补丁基线", 404);
    if (row.sequence === null) throw new ApiError("该版本补丁序号已用完", 409);
    return { version, commit, baselineId: row.baselineId, sequence: row.sequence };
  }

  async register(p: Registration, now: string) {
    // A reservation is invisible until a verified artifact is registered exactly once.
    const result = await this.db.prepare(`UPDATE app_patches SET sha256=?, size=?, created_at=?, updated_at=?
      WHERE app_id=? AND baseline_id=? AND sequence=? AND commit_sha=? AND sha256 IS NULL`)
      .bind(p.sha256, p.size, now, now, this.app, p.baselineId, p.sequence, p.commit).run();
    if (result.meta.changes) return true;
    const existing = await this.db.prepare(`SELECT sha256, size FROM app_patches
      WHERE app_id=? AND baseline_id=? AND sequence=? AND commit_sha=?`)
      .bind(this.app, p.baselineId, p.sequence, p.commit).first<{ sha256: string; size: number }>();
    if (!existing) throw new ApiError("未找到该提交对应的补丁序号", 404);
    if (existing.sha256 !== p.sha256 || existing.size !== p.size) throw new ApiError("该基线的补丁序号已用于不同文件", 409);
    return false;
  }

  async change(baselineId: string, sequence: number, change: Change, now: string) {
    const current = await this.db.prepare(`SELECT ${columns} FROM app_patches
      WHERE app_id=? AND baseline_id=? AND sequence=? AND sha256 IS NOT NULL`).bind(this.app, baselineId, sequence).first<Row>();
    if (!current || current.revision !== change.revision) throw new ApiError("记录已变化，请刷新后重试", 409);
    if (current.status === "revoked") throw new ApiError("补丁已撤回", 409);

    // Disabling retains the last audience and restart policy. Revocation releases references.
    const policy = change.status === "active" ? change : decode(current);
    const ids = JSON.stringify(change.status === "revoked" || policy.releaseType === "full" ? [] : policy.segmentIds);
    const row = await this.db.prepare(`UPDATE app_patches SET status=?, release_type=?, mode=?,
      segment_ids=?, revision=revision+1, updated_at=?
      WHERE app_id=? AND baseline_id=? AND sequence=? AND revision=? AND sha256 IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM segments WHERE id=ref.value))
      RETURNING ${columns}`).bind(change.status, policy.releaseType, policy.mode, ids, now, this.app,
        baselineId, sequence, change.revision, ids).first<Row>();
    if (!row) throw new ApiError("补丁状态或灰度人群已变化，请刷新后重试", 409);
    return decode(row);
  }

  async list(baselineId: string, { page, pageSize }: PageQuery) {
    const [count, rows] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT COUNT(*) AS total FROM app_patches WHERE app_id=? AND baseline_id=? AND sha256 IS NOT NULL").bind(this.app, baselineId),
      this.db.prepare(`SELECT ${columns} FROM app_patches WHERE app_id=? AND baseline_id=? AND sha256 IS NOT NULL
        ORDER BY sequence DESC LIMIT ? OFFSET ?`).bind(this.app, baselineId, pageSize, (page - 1) * pageSize),
    ]);
    return { items: (rows!.results as Row[]).map(decode), total: Number(count!.results[0]!.total) };
  }

  async delivery(baselineId: string) {
    const rows = await this.db.prepare(`SELECT ${columns} FROM app_patches WHERE app_id=? AND baseline_id=?
      AND sha256 IS NOT NULL AND status IN ('active','revoked') ORDER BY sequence DESC`).bind(this.app, baselineId).all<Row>();
    return rows.results.map(decode);
  }
}
