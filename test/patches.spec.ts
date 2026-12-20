import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import sql from "../migrations/0004_reservations_and_api_tokens.sql?raw";
import { createApp } from "../src/app";
import { clean, migrate, now, read, request, segment } from "./segment-fixture";

const versions = "/api/admin/buaa-classhopper/versions";
const admin = versions + "/1.6.0/patches";
const baseline = "a".repeat(32), sha256 = "b".repeat(64);
const commit = "c".repeat(40), nextCommit = "d".repeat(40);
const registration = { baselineId: baseline, sequence: 1, sha256, size: 150, commit };
const reserve = (token: string, version = "1.6.0", sha = commit) =>
  request("/api/token/buaa-classhopper/versions/patches/reserve", "POST",
    { version, commit: sha }, { Authorization: `Bearer ${token}` });
const issue = (permission = "patches:create") => request("/api/admin/buaa-classhopper/api-tokens", "POST",
  { name: "热更新", permissions: [permission] }).then(read<{ token: string }>);
const create = (token: string, extra = {}) => request("/api/token/buaa-classhopper/versions/patches", "POST",
  { ...registration, ...extra }, { Authorization: `Bearer ${token}` });
const change = (revision: number, fields: object, seq = 1) =>
  request(`${admin}/${seq}`, "PUT", { revision, ...fields });
const check = (auth = false, id = baseline) => request(`/api/buaa-classhopper/versions/patches/${id}`, "GET", undefined,
  auth ? { Authorization: "Bearer valid-buaa-classhopper" } : {}).then(read);
const full = { status: "active", releaseType: "full", mode: "silent" };
const none = { patch: null, revoked: [] };

beforeAll(async () => {
  await env.API_PLATFORM_DB.batch(sql.split(";").filter(s => s.trim()).map(s => env.API_PLATFORM_DB.prepare(s)));
  await migrate();
});
async function registerVersion(version: string, baselineId?: string) {
  const { token } = await issue("versions:create");
  return request("/api/token/buaa-classhopper/versions", "POST",
    { version, versionCode: Number(version.split(".")[1]) + 1000, baselineId }, { Authorization: `Bearer ${token}` });
}
beforeEach(async () => {
  await clean();
  await env.API_PLATFORM_DB.prepare("DELETE FROM api_tokens").run();
  expect((await registerVersion("1.6.0", baseline)).status).toBe(201);
});

describe("ClassHopper patches", () => {
  it("atomically allocates per baseline and hides unfinished builds", async () => {
    const { token } = await issue();
    expect((await reserve((await issue("versions:create")).token)).status).toBe(403);
    expect((await reserve(token, "v1.6.0")).status).toBe(400);
    expect((await reserve(token, "1.6.0", "main")).status).toBe(400);
    expect((await reserve(token, "9.9.9")).status).toBe(404);
    expect((await registerVersion("1.8.0")).status).toBe(201);
    expect((await reserve(token, "1.8.0")).status).toBe(404);
    expect((await create(token)).status).toBe(404);
    const results = await Promise.all([commit, nextCommit, commit].map(sha =>
      reserve(token, "1.6.0", sha).then(read<{ sequence: number; commit: string }>)));
    expect(results[0]).toEqual(results[2]);
    expect(results[0]).toMatchObject({ version: "1.6.0", baselineId: baseline, commit });
    expect(results.slice(0, 2).map(r => r.sequence).sort()).toEqual([1, 2]);
    expect(await request(admin).then(read)).toEqual({ items: [], total: 0 });
    expect(await request(versions + "/1.6.0").then(read)).toMatchObject({ patchCount: 0 });
    expect((await change(1, full)).status).toBe(409);
    expect(await check()).toEqual(none);
    expect((await create(token, { sequence: results[1]!.sequence })).status).toBe(404);
    expect((await create(token, { sequence: results[0]!.sequence })).status).toBe(201);
    expect(await reserve(token).then(read)).toEqual(results[0]);
    expect(await request(admin).then(read)).toMatchObject({ total: 1 });
    expect(await reserve(token, "1.6.0", "f".repeat(40)).then(read)).toMatchObject({ sequence: 3 });
  });

  it("cleans up unregistered sequences when deleting a version", async () => {
    const { token } = await issue();
    await reserve(token).then(read);
    expect((await request(versions + "/1.6.0", "DELETE", { revision: 1 })).status).toBe(200);
    expect((await create(token)).status).toBe(404);
    expect((await registerVersion("1.6.0", baseline)).status).toBe(201);
    expect(await reserve(token, "1.6.0", nextCommit).then(read)).toMatchObject({ sequence: 1 });
  });

  it("binds each patch to one registered version and retains revocations", async () => {
    const { token } = await issue();
    const other = "e".repeat(32);
    expect((await create(token, { baselineId: other })).status).toBe(404);
    expect((await registerVersion("1.7.0", baseline)).status).toBe(409);
    expect((await registerVersion("1.7.0", other)).status).toBe(201);
    expect((await registerVersion("1.8.0")).status).toBe(201);
    expect((await request(versions + "/1.8.0/patches")).status).toBe(404);
    expect((await request(versions + "/1.6.0", "PATCH", { revision: 1, baselineId: other })).status).toBe(400);
    expect((await request(versions + "/1.6.0", "PATCH", { revision: 1, versionCode: 50 })).status).toBe(409);
    expect(await reserve(token).then(read)).toMatchObject({ baselineId: baseline, sequence: 1 });
    expect(await reserve(token, "1.7.0").then(read)).toMatchObject({ baselineId: other, sequence: 1 });
    expect((await create(token, { version: "1.7.0" })).status).toBe(400);
    expect((await create(token)).status).toBe(201);
    expect(await request(versions + "/1.7.0/patches").then(read)).toEqual({ items: [], total: 0 });
    expect((await create(token, { baselineId: other })).status).toBe(201);
    expect((await change(1, { status: "revoked" })).status).toBe(200);
    expect(await check(false, other)).toEqual(none);
    expect(await request(versions + "/1.6.0").then(read)).toMatchObject({ baselineId: baseline, patchCount: 1 });
    expect((await request(versions + "/1.6.0", "DELETE", { revision: 1 })).status).toBe(409);
    expect((await request(versions + "/1.8.0", "DELETE", { revision: 1 })).status).toBe(200);
  });

  it("enables version and patch registration for another app without ClassHopper privileges", async () => {
    const apps = [{ id: "other", name: "Other", versions: { patches: true } }];
    const app = createApp(async () => ({ subject: "admin", email: null }), now, apps);
    const send = async (path: string, body?: object, token?: string) => app.request(path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }, env);
    expect(await send("/api/admin/apps").then(read)).toEqual({ items: apps });
    const tokens = "/api/admin/other/api-tokens";
    expect((await send(tokens, { name: "denied", permissions: ["reservations:read"] })).status).toBe(400);
    const { token } = await send(tokens, { name: "test", permissions: ["versions:create", "patches:create"] }).then(read<{ token: string }>);
    const path = "/api/token/other/versions";
    expect((await send(path, { version: "1.6.0", versionCode: 1, baselineId: baseline }, token)).status).toBe(201);
    expect((await send(path + "/patches/reserve", { version: "1.6.0", commit }, token)).status).toBe(200);
    expect((await send(path + "/patches", registration, token)).status).toBe(201);
    expect((await create(token)).status).toBe(401);
    expect(await request(admin).then(read)).toEqual({ items: [], total: 0 });
    expect(await send("/api/admin/other/versions/1.6.0/patches").then(read)).toMatchObject({ total: 1 });
  });

  it("does not expose patch routes or permissions by default", async () => {
    expect((await request("/api/admin/second_app/versions/1.6.0/patches")).status).toBe(404);
    expect((await request("/api/second_app/versions/patches/" + baseline)).status).toBe(404);
    expect((await request("/api/token/second_app/versions/patches/reserve", "POST", { version: "1.6.0", commit })).status).toBe(404);
    expect((await request("/api/token/second_app/versions/patches", "POST", registration)).status).toBe(404);
    expect((await request("/api/admin/second_app/api-tokens", "POST", { name: "test", permissions: ["patches:create"] })).status).toBe(400);
  });

  it("keeps registration immutable and independent of rollout", async () => {
    const { token } = await issue();
    await reserve(token).then(read);
    expect((await create((await issue("versions:create")).token)).status).toBe(403);
    for (const extra of [full, { segmentIds: [] }, { mode: "silent" }, { sequence: 0 }, { size: 67108865 }]) {
      expect((await create(token, extra)).status).toBe(400);
    }
    expect((await create(token)).status).toBe(201);
    expect(await check(true)).toEqual(none);
    expect(await request(admin).then(read)).toMatchObject({ items: [{ status: "inactive", releaseType: "gray", segmentIds: [] }] });
    for (const bad of [{ status: "active" }, { ...full, segmentIds: [] }, { ...full, mode: "force" },
      { ...full, releaseType: "unknown" }, { status: "invalid" }]) {
      expect((await change(1, bad)).status).toBe(400);
    }
    expect((await change(1, full)).status).toBe(200);
    expect((await create(token)).status).toBe(200);
    expect((await create(token, { sha256: "c".repeat(64) })).status).toBe(409);
    expect(await request(admin).then(read)).toMatchObject({ items: [{ baselineId: baseline, sequence: 1, sha256, ...full, revision: 2 }] });
    expect(await check(false, "d".repeat(32))).toEqual(none);
  });

  it("isolates segments, blocks stale writes, disables and reports revocations anonymously", async () => {
    const { token } = await issue();
    const group = await segment("内测", { sso_id: ["user-1"] });
    await reserve(token).then(read);
    await create(token);
    await change(1, full);
    await reserve(token, "1.6.0", nextCommit).then(read);
    await create(token, { sequence: 2, commit: nextCommit });
    const gray = { status: "active", releaseType: "gray", mode: "prompt", segmentIds: [group.id] };
    expect((await change(1, { ...gray, segmentIds: [] }, 2)).status).toBe(400);
    expect((await change(1, gray, 2)).status).toBe(200);
    expect((await change(1, full, 2)).status).toBe(409);
    expect((await request(`/api/admin/segments/${group.id}`, "DELETE", { revision: 1 })).status).toBe(409);
    expect(await check(true)).toEqual({ patch: { sequence: 2, mode: "prompt", sha256, size: 150 }, revoked: [] });
    expect(await check()).toMatchObject({ patch: { sequence: 1 } });
    const disabled = await change(2, { status: "inactive" }, 2).then(read);
    expect(disabled).toMatchObject({ ...gray, status: "inactive", revision: 3 });
    expect((await create(token, { sequence: 2, commit: nextCommit })).status).toBe(200);
    expect(await check(true)).toMatchObject({ patch: { sequence: 1 } });
    expect(await change(3, gray, 2).then(read)).toMatchObject({ ...gray, revision: 4 });
    expect(await check(true)).toMatchObject({ patch: { sequence: 2, mode: "prompt" } });
    expect(await change(4, full, 2).then(read)).toMatchObject({ ...full, segmentIds: [], revision: 5 });
    await change(2, { status: "revoked" });
    expect(await check()).toMatchObject({ patch: { sequence: 2 }, revoked: [1] });
    expect((await change(3, full)).status).toBe(409);
    expect(await reserve(token).then(read)).toMatchObject({ sequence: 1 });
    expect((await create(token)).status).toBe(200);
    expect(await check()).toMatchObject({ revoked: [1] });
    await change(5, { status: "revoked" }, 2);
    expect(await check()).toEqual({ patch: null, revoked: [2, 1] });
    expect((await request(`/api/buaa-classhopper/versions/patches/${baseline}`)).headers.get("Cache-Control")).toBe("no-store");
  });
});
