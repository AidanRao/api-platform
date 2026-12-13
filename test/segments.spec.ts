import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, apps, clean, migrate, now, read, request, segment } from "./segment-fixture";
import { emptyMembers, matchesMembers, mergeMembers, segmentInputSchema, type VersionSummary, type Segment } from "../src/features/segments/schema";
import { SegmentRepository } from "../src/features/segments/repository";
import { SegmentMemberStore } from "../src/features/segments/member-store";
import { createApp } from "../src/app";
import { ApiError } from "../src/http/errors";
import { defineApps, isAdminPage } from "../src/apps/registry";

beforeAll(migrate); beforeEach(clean); afterEach(() => vi.restoreAllMocks());
describe("shared segments", () => {
  it("normalizes independent lists and matches any exact field", () => {
    const value = segmentInputSchema.parse({ name: " 人群 ", members: { student_name: [" 张三 ", "张三"], student_id: ["01"], sso_id: ["Alice"] } });
    expect(value.name).toBe("人群"); expect(value.members.student_name).toEqual(["张三"]);
    expect(matchesMembers(value.members, { student_name: "张三", student_id: "wrong" })).toBe(true);
    expect(matchesMembers(value.members, { student_id: "01" })).toBe(true);
    expect(matchesMembers(value.members, { sso_id: "Alice" })).toBe(true);
    expect(matchesMembers(value.members, { sso_id: "alice" })).toBe(false);
    expect(matchesMembers(value.members, {})).toBe(false);
    expect(mergeMembers([{ members: value.members }, { members: value.members }])).toEqual(value.members);
    expect(segmentInputSchema.safeParse({ ...value, description: "unsupported" }).success).toBe(false);
  });
  it("stores identities only in KV and exposes summaries without internal snapshot keys", async () => {
    const s = await segment("共享人群", { student_name: ["张三", "张三"], student_id: ["01"], sso_id: ["user-1"] });
    expect(s.counts).toEqual({ student_name: 1, student_id: 1, sso_id: 1 });
    const stored = await env.API_PLATFORM_DB.prepare("SELECT * FROM segments WHERE id=?").bind(s.id).first();
    expect(JSON.stringify(stored)).not.toContain("user-1"); expect(stored).not.toHaveProperty("description");
    const snapshot = await env.API_PLATFORM_KV.get(String(stored!.snapshot_key), "json");
    expect(snapshot).toMatchObject({ segmentId: s.id, members: { sso_id: ["user-1"] } });
    const response = await request("/api/admin/segments?search=共享"); expect(response.headers.get("Cache-Control")).toBe("no-store");
    const list = await read<{ items: Record<string, unknown>[]; total: number }>(response);
    expect(list.total).toBe(1); expect(list.items[0]).not.toHaveProperty("snapshotKey"); expect(list.items[0]).not.toHaveProperty("members");
    expect((await request(`/api/admin/segments/${s.id}/references`)).status).toBe(404);
    expect(isAdminPage(`/admin/segments/${s.id}`, apps)).toBe(true);
    expect(() => defineApps([{ id: "segments", name: "reserved" }])).toThrow();
  });
  it("rejects old fields and protects every segment endpoint with Access", async () => {
    expect((await request("/api/admin/segments", "POST", { name: "x", description: "no", members: emptyMembers() })).status).toBe(400);
    const denied = createApp(async () => { throw new ApiError("禁止访问", 403); }, now, apps);
    expect((await denied.request("https://test/api/admin/segments", {}, env)).status).toBe(403);
    expect((await app.request("https://test/api/admin/segments", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }, env)).status).toBe(400);
  });
  it("publishes one complete snapshot when updates race", async () => {
    const s = await segment();
    const results = await Promise.all(["one", "two"].map((id) => request(`/api/admin/segments/${s.id}`, "PUT", { revision: 1, name: id, members: { ...emptyMembers(), sso_id: [id] } })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const current = await request(`/api/admin/segments/${s.id}`).then(read<Segment>);
    expect(current.members.sso_id).toEqual([current.name]); expect(current.revision).toBe(2); expect(current.counts.sso_id).toBe(1);
  });
  it("keeps committed metadata when KV writes fail and rejects missing or invalid snapshots", async () => {
    const s = await segment();
    vi.spyOn(SegmentMemberStore.prototype, "write").mockRejectedValueOnce(new ApiError("人群名单保存失败", 503));
    expect((await request(`/api/admin/segments/${s.id}`, "PUT", { revision: 1, name: "changed", members: { ...emptyMembers(), student_id: ["01"] } })).status).toBe(503);
    const repo = new SegmentRepository(env.API_PLATFORM_DB), row = (await repo.get(s.id))!;
    expect(row.name).toBe(s.name); expect(row.revision).toBe(1);
    await env.API_PLATFORM_DB.prepare("UPDATE segments SET snapshot_key=? WHERE id=?").bind(`missing:${crypto.randomUUID()}`, s.id).run();
    expect((await request(`/api/admin/segments/${s.id}`)).status).toBe(503);
    const bad = `invalid:${crypto.randomUUID()}`; await env.API_PLATFORM_KV.put(bad, "not-json");
    await expect(new SegmentMemberStore(env.API_PLATFORM_KV).read(s.id, bad)).rejects.toMatchObject({ status: 503 });
  });
  it("retains every revision across updates and restores, releasing shared snapshots only on segment deletion", async () => {
    const s = await segment(), path = `/api/admin/segments/${s.id}`;
    const db = env.API_PLATFORM_DB, kv = env.API_PLATFORM_KV, repo = new SegmentRepository(db);
    const originalKey = (await repo.get(s.id))!.snapshotKey;
    const put = async (revision: number, name: string, student_id: string[]) =>
      request(path, "PUT", { revision, name, members: { ...emptyMembers(), student_id } }).then(read<Segment>);
    await put(1, "改名", []);
    expect((await repo.get(s.id))!.snapshotKey).toBe(originalKey);
    for (let rev = 2; rev <= 11; rev++) await put(rev, "新名单", [String(rev)]);
    const versions = await request(path + "/versions").then(read<{ revision: number }[]>);
    expect(versions.map((v) => v.revision)).toEqual([12,11,10,9,8,7,6,5,4,3,2,1]);
    expect(versions[0]).not.toHaveProperty("snapshotKey");
    expect(versions[0]).not.toHaveProperty("members");
    expect(versions.at(-2)).toMatchObject({ revision: 2, change: { renamed: true, added: { student_id: 0 }, removed: { student_id: 0 } } });
    expect(await request(path + "/versions/1").then(read<unknown>)).toMatchObject({ name: s.name, members: emptyMembers() });
    expect(await request(path + "/versions/2").then(read<unknown>)).toMatchObject({ name: "改名", members: emptyMembers() });
    const restored = await request(path + "/versions/1/restore", "POST", { revision: 12 }).then(read<Segment>);
    expect(restored).toMatchObject({ name: s.name, revision: 13, members: emptyMembers() });
    expect(await kv.get(originalKey)).not.toBeNull();
    const again = await request(path + "/versions/12/restore", "POST", { revision: 13 }).then(read<Segment>);
    expect(again.members.student_id).toEqual(["11"]);
    expect(await request(path + "/versions").then(read<VersionSummary[]>)).toHaveLength(14);
    const restoredKey = (await repo.get(s.id))!.snapshotKey;
    const remove = vi.spyOn(kv, "delete").mockRejectedValueOnce(new Error("temporary"));
    expect((await request(path, "DELETE", { revision: 14 })).status).toBe(200);
    expect(remove.mock.calls.filter(([key]) => key === restoredKey)).toHaveLength(1);
    expect(await kv.get(restoredKey)).not.toBeNull();
    expect(await kv.get(originalKey)).toBeNull();
    expect(await repo.get(s.id)).toBeNull();
  });
  it("persists normalized per-field changes, including restore, and reads legacy arrays", async () => {
    const first = await segment("初版", { student_id: ["01"], sso_id: ["a"] });
    const path = `/api/admin/segments/${first.id}`;
    const versions = () => request(path + "/versions").then(read<VersionSummary[]>);
    expect((await versions())[0]?.change).toMatchObject({ added: { student_id: 1, sso_id: 1 } });
    const second = { name: "改名", revision: 1, members: { student_name: ["张三"], student_id: ["02", "02"], sso_id: [] } };
    await request(path, "PUT", second).then(read<Segment>);
    await request(path + "/versions/1/restore", "POST", { revision: 2 }).then(read<Segment>);
    const storeRead = vi.spyOn(SegmentMemberStore.prototype, "read");
    const saved = await versions();
    const added = { student_name: 1, student_id: 1, sso_id: 0 }, removed = { student_name: 0, student_id: 1, sso_id: 1 };
    expect(saved[1]?.change).toEqual({ renamed: true, added, removed });
    expect(saved[0]?.change).toEqual({ renamed: true, added: removed, removed: added });
    expect(storeRead).not.toHaveBeenCalled();
    const db = env.API_PLATFORM_DB;
    const raw = await db.prepare("SELECT history_json FROM segments WHERE id=?").bind(first.id).first<string>("history_json");
    const history = JSON.parse(raw!).versions.map(({ change: _, ...v }: { change?: unknown }) => v);
    const replaceHistory = (rows: unknown[]) => db.prepare("UPDATE segments SET history_json=? WHERE id=?").bind(JSON.stringify(rows), first.id).run();
    await replaceHistory(history);
    expect(await versions()).toEqual(saved);
    await replaceHistory(history.slice(0, 1));
    expect((await versions())[1]?.change).toBeNull();
    expect((await versions())[0]?.change).toEqual(saved[0]?.change);
  });
  it("commits only one revision when a restore and save race", async () => {
    const s = await segment(), path = `/api/admin/segments/${s.id}`;
    await request(path, "PUT", { name: "第二版", revision: 1, members: emptyMembers() }).then(read<Segment>);
    const results = await Promise.all([
      request(path, "PUT", { name: "第三版", revision: 2, members: { ...emptyMembers(), student_id: ["03"] } }),
      request(path + "/versions/1/restore", "POST", { revision: 2 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const versions = await request(path + "/versions").then(read<{ revision: number }[]>);
    expect(versions.map((v) => v.revision)).toEqual([3,2,1]);
    expect((await request(path + "/versions/1/restore", "POST", { revision: 2 })).status).toBe(409);
  });
  it("honors foreign keys from a future consumer without adding a consumer registry", async () => {
    const s = await segment();
    await env.API_PLATFORM_DB.prepare("CREATE TABLE future_segment_use(segment_id TEXT PRIMARY KEY REFERENCES segments(id) ON DELETE RESTRICT)").run();
    try {
      await env.API_PLATFORM_DB.prepare("INSERT INTO future_segment_use VALUES(?)").bind(s.id).run();
      const response = await request(`/api/admin/segments/${s.id}`, "DELETE", { revision: s.revision }); expect(response.status).toBe(409);
      expect(await response.text()).not.toContain("future_segment_use");
      await env.API_PLATFORM_DB.prepare("DELETE FROM future_segment_use").run();
      expect((await request(`/api/admin/segments/${s.id}`, "DELETE", { revision: s.revision + 1 })).status).toBe(409);
      expect((await request(`/api/admin/segments/${s.id}`, "DELETE", { revision: s.revision })).status).toBe(200);
    } finally { await env.API_PLATFORM_DB.prepare("DROP TABLE future_segment_use").run(); }
  });
});
