import { ApiError } from "../../http/errors";
import type { FeatureFlag, FeatureFlagFields } from "./schema";

type Row = Omit<FeatureFlag, "segmentIds"> & { segmentIds: string };
const columns = "key, mode, revision, segment_ids AS segmentIds";
const segmentsExist = `NOT EXISTS (
  SELECT 1 FROM json_each(?) AS ref WHERE NOT EXISTS (SELECT 1 FROM segments WHERE id = ref.value)
)`;

const decode = (row: Row): FeatureFlag => ({ ...row, segmentIds: (JSON.parse(row.segmentIds) as string[]).sort() });

export class FeatureFlagRepository {
  private readonly db: D1DatabaseSession;

  constructor(db: D1Database, private readonly appId: string) {
    this.db = db.withSession("first-primary");
  }

  async get(key: string) {
    const row = await this.db.prepare(`SELECT ${columns} FROM app_feature_flags WHERE app_id = ? AND key = ?`)
      .bind(this.appId, key).first<Row>();
    return row ? decode(row) : null;
  }

  async list({ page, pageSize }: { page: number; pageSize: number }) {
    const [count, rows] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT COUNT(*) AS total FROM app_feature_flags WHERE app_id = ?").bind(this.appId),
      this.db.prepare(`SELECT ${columns} FROM app_feature_flags WHERE app_id = ? ORDER BY key LIMIT ? OFFSET ?`)
        .bind(this.appId, pageSize, (page - 1) * pageSize),
    ]);
    return { items: (rows!.results as Row[]).map(decode), page, pageSize, total: Number(count!.results[0]!.total) };
  }

  async fullKeys() {
    const { results } = await this.db.prepare("SELECT key FROM app_feature_flags WHERE app_id = ? AND mode = 'full' ORDER BY key")
      .bind(this.appId).all<{ key: string }>();
    return results.map(({ key }) => key);
  }

  async targets() {
    const { results } = await this.db.prepare(`SELECT ${columns} FROM app_feature_flags WHERE app_id = ? ORDER BY key`)
      .bind(this.appId).all<Row>();
    return results.map(decode);
  }

  async save(key: string, fields: FeatureFlagFields, expectedRevision?: string): Promise<FeatureFlag> {
    const revision = crypto.randomUUID();
    const segmentIds = JSON.stringify(fields.segmentIds);
    const statement = expectedRevision === undefined
      ? this.db.prepare(`INSERT INTO app_feature_flags (app_id, key, mode, segment_ids, revision)
          SELECT ?, ?, ?, ?, ? WHERE ${segmentsExist} ON CONFLICT (app_id, key) DO NOTHING`)
        .bind(this.appId, key, fields.mode, segmentIds, revision, segmentIds)
      : this.db.prepare(`UPDATE app_feature_flags SET mode = ?, segment_ids = ?, revision = ?
          WHERE app_id = ? AND key = ? AND revision = ? AND ${segmentsExist}`)
        .bind(fields.mode, segmentIds, revision, this.appId, key, expectedRevision, segmentIds);

    const result = await statement.run();
    if (!result.meta.changes) {
      const current = await this.get(key);
      if (expectedRevision === undefined && current) throw new ApiError("功能 key 已存在", 409);
      if (expectedRevision !== undefined && !current) throw new ApiError("功能不存在", 404);
      if (current && current.revision !== expectedRevision) throw new ApiError("功能已被修改，请核对最新配置后重试", 409);
      throw new ApiError("所选人群已失效，请重新选择", 409);
    }
    return { ...fields, key, revision };
  }

  async delete(key: string, revision: string) {
    const result = await this.db.prepare("DELETE FROM app_feature_flags WHERE app_id = ? AND key = ? AND revision = ?")
      .bind(this.appId, key, revision).run();
    if (!result.meta.changes) {
      if (!await this.get(key)) throw new ApiError("功能不存在", 404);
      throw new ApiError("功能已被修改，请核对最新配置后重试", 409);
    }
  }
}
