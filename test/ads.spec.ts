import { request as ssoRequest, segment } from "./segment-fixture";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import migration from "../migrations/0005_ads.sql?raw";
import slotMigration from "../migrations/0006_ads_slots_always_enabled.sql?raw";
import labelMigration from "../migrations/0009_ads_show_ad_label.sql?raw";
import rulesMigration from "../migrations/0010_ads_match_rules.sql?raw";
import { createApp } from "../src/app";
import { defineApps } from "../src/apps/registry";
import { AdsRepository } from "../src/features/ads/repository";
import {
  campaignPatchSchema,
  targetUrlSchema,
  placementFiltersSchema,
  type AdContent,
  type Campaign,
  type Creative,
  type AdSlot,
  type Placement,
} from "../src/features/ads/schema";
const apps = defineApps([
  { id: "buaa-classhopper", name: "BUAA" },
  { id: "second-app", name: "Second" },
]);
let now = new Date("2026-10-22T00:00:00.000Z");
const app = createApp(
  async () => ({ subject: "admin", email: "admin@test.com" }),
  () => now,
  apps,
);
const testEnv = {
  ...env,
  OSS_BUCKET: "test",
  OSS_REGION: "cn-hangzhou",
  OSS_PREFIX: "api-platform",
};
const image =
  "https://test.oss-cn-hangzhou.aliyuncs.com/api-platform/images/00000000-0000-4000-8000-000000000001.png";
const base = "/api/admin/ads";
const scoped = (appId = "buaa-classhopper") => `/api/admin/${appId}/ads`;
const publicUrl = (appId = "buaa-classhopper", key = "home") =>
  `/api/${appId}/ads/slots/${key}`;
const request = async (path: string, method = "GET", body?: unknown, headers?: HeadersInit) =>
  app.request(
    `https://example.com${path}`,
    {
      method,
      headers: body === undefined ? headers : { "Content-Type": "application/json" },
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
          }),
    },
    testEnv,
  );
async function read<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { data: T; msg: string };
  expect(response.status, body.msg).toBeLessThan(300);
  return body.data;
}
const campaign = (input = {}) =>
  request(`${base}/campaigns`, "POST", {
    name: "活动",
    enabled: true,
    ...input,
  }).then(read<Campaign>);
const creative = (input = {}) =>
  request(`${base}/creatives`, "POST", {
    name: "素材",
    type: "image",
    draft: { imageUrl: image, title: "原始素材" },
    ...input,
  }).then(read<Creative>);
const slot = (appId = "buaa-classhopper", input = {}) =>
  request(`${scoped(appId)}/slots`, "POST", {
    slotKey: "home",
    name: "首页",
    format: "banner",
    ...input,
  }).then(read<AdSlot>);
const placement = (
  a: Campaign,
  c: Creative,
  appId = "buaa-classhopper",
  input = {},
) =>
  request(`${scoped(appId)}/placements`, "POST", {
    campaignId: a.id,
    creativeId: c.id,
    slotKey: "home",
    enabled: true,
    targetUrl: "buaa-classhopper://annoucement/ANNC-1",
    ...input,
  }).then(read<Placement>);
const delivery = (appId = "buaa-classhopper", version?: string) =>
  request(publicUrl(appId), "GET", undefined, version === undefined ? undefined : { "X-App-Version": version }).then(
    read<{
      items: {
        creativeId: string;
        publishedVersion: number;
        content: { title: string };
        targetUrl: string | null;
        showAdLabel: boolean;
      }[];
    }>,
  );
beforeAll(async () => {
  const apply = (sql: string) => env.API_PLATFORM_DB.batch(
    sql.split(";").filter((statement) => statement.trim())
      .map((statement) => env.API_PLATFORM_DB.prepare(statement)),
  );
  await apply(migration);
  // Existing disabled slots retain their configuration when the column is removed.
  await env.API_PLATFORM_DB.prepare(
    "INSERT INTO ad_slots(app_id,slot_key,name,format,enabled,max_items,created_at,updated_at) VALUES(?,?,?,?,0,?,?,?)",
  ).bind("buaa-classhopper", "legacy", "旧广告位", "carousel", 3, now.toISOString(), now.toISOString()).run();
  await apply(slotMigration);
  // Existing placements must keep their visible label after migration.
  await env.API_PLATFORM_DB.prepare("INSERT INTO ad_campaigns(id,name,created_at,updated_at) VALUES('legacy-campaign','旧活动',?,?)").bind(now.toISOString(), now.toISOString()).run();
  await env.API_PLATFORM_DB.prepare("INSERT INTO ad_creatives(id,name,type,draft,created_at,updated_at) VALUES('legacy-creative','旧素材','image','{}',?,?)").bind(now.toISOString(), now.toISOString()).run();
  await env.API_PLATFORM_DB.prepare("INSERT INTO ad_placements(id,campaign_id,app_id,slot_key,creative_id,priority,created_at,updated_at) VALUES('legacy-placement','legacy-campaign','buaa-classhopper','legacy','legacy-creative',7,?,?)").bind(now.toISOString(), now.toISOString()).run();
  await apply(labelMigration);
  await apply(rulesMigration);
  for (const query of inject("segmentMigration")) await env.API_PLATFORM_DB.prepare(query).run();
  expect(await new AdsRepository(env.API_PLATFORM_DB).placement("buaa-classhopper", "legacy-placement"))
    .toMatchObject({ showAdLabel: true, matchRules: {}, priority: 7 });
  const migrated = await new AdsRepository(env.API_PLATFORM_DB).slot("buaa-classhopper", "legacy");
  expect(migrated).toMatchObject({ slotKey: "legacy", name: "旧广告位", format: "carousel", maxItems: 3, revision: 1 });
  expect(migrated).not.toHaveProperty("enabled");
});
beforeEach(async () => {
  await env.API_PLATFORM_DB.batch(
    [
      "ad_placements",
      "app_versions",
      "segments",
      "ad_slots",
      "ad_creative_versions",
      "ad_creatives",
      "ad_campaigns",
    ].map((table) => env.API_PLATFORM_DB.prepare(`DELETE FROM ${table}`)),
  );
  now = new Date("2026-10-22T00:00:00.000Z");
});
describe("placement matching rules", () => {
  const appId = "buaa-classhopper";
  const target = "2.10.0";
  const versionMatch = (operator: string, version = target) => ({ appVersion: { operator, version } });
  const register = (id = appId) => request(`/api/admin/${id}/versions`, "POST", { version: target, versionCode: 21000 });
  const patch = (p: Placement, fields: object) =>
    request(`${scoped()}/placements/${p.id}`, "PATCH", { revision: p.revision, ...fields });

  const getItems = async (auth?: string, version = target) => {
    const response = await ssoRequest(publicUrl(), "GET", undefined, {
      "X-App-Version": version, ...(auth ? { Authorization: auth } : {}),
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { items } = await read<{ items: { placementId: string }[] }>(response);
    for (const item of items) {
      expect(item).not.toHaveProperty("segment");
      expect(item).not.toHaveProperty("matchRules");
    }
    return items.map(item => item.placementId);
  };
  const valid = "Bearer valid-buaa-classhopper";
  const group = (operator: string, ...segmentIds: string[]) => ({ segment: { operator, segmentIds } });

  it("matches only SSO IDs, handles anonymous, invalid and unavailable identities, and fills the carousel", async () => {
    await register();
    const a = await campaign(), c = await creative();
    await slot(appId, { format: "carousel", maxItems: 2 });
    const other = await segment("同名", { student_id: ["user-1"], student_name: ["user-1"], sso_id: ["user-2"] });
    const member = await segment("命中", { sso_id: ["user-1"] });
    const add = (priority: number, matchRules = {}) => placement(a, c, appId, { priority, matchRules });
    const include = await add(50, { ...group("in", other.id, member.id), ...versionMatch(">=") });
    const exclude = await add(40, group("notIn", member.id, other.id));
    const outside = await add(30, group("notIn", other.id));
    const plain = await add(20), last = await add(10);
    expect(await getItems(valid)).toEqual([include.id, outside.id]);
    expect(await getItems(valid, "1.0.0")).toEqual([outside.id, plain.id]);
    for (const auth of [undefined, "Basic bogus", "Bearer expired", "Bearer valid-second_app"]) {
      expect(await getItems(auth)).toEqual([exclude.id, outside.id]);
    }
    expect(await getItems("Bearer unavailable")).toEqual([plain.id, last.id]);
    const key = await env.API_PLATFORM_DB.prepare("SELECT snapshot_key FROM segments WHERE id=?").bind(member.id).first<string>("snapshot_key");
    await env.API_PLATFORM_KV.delete(key!);
    expect(await getItems(valid)).toEqual([outside.id, plain.id]);
    expect(await getItems()).toEqual([exclude.id, outside.id]);
    // One positive result is sufficient to decide a union even with an unreadable list.
    const hit = await segment("其他命中", { sso_id: ["user-1"] });
    await patch(include, { matchRules: group("in", hit.id, member.id) }).then(read<Placement>);
    expect(await getItems(valid)).toEqual([include.id, outside.id]);
  });

  it("validates references, protects disabled placements, and applies live membership including restore", async () => {
    const a = await campaign(), c = await creative();
    await slot();
    const g = await segment("测试", { sso_id: ["user-1"] });
    const path = `/api/admin/segments/${g.id}`;
    const missing = "SEGM-20261215-ABCDEFGHIJ";
    const create = (matchRules: object) => request(`${scoped()}/placements`, "POST", {
      campaignId: a.id, slotKey: "home", creativeId: c.id, matchRules,
    });
    for (const rule of [group("in"), group("other", g.id), group("notIn", "bad"), group("in", ...Array(101).fill(g.id))])
      expect((await create(rule)).status).toBe(400);
    expect((await create(group("notIn", missing))).status).toBe(409);
    let p = await create(group("in", g.id, g.id)).then(read<Placement>);
    expect(p.matchRules).toEqual(group("in", g.id));
    expect((await request(path, "DELETE", { revision: 1 })).status).toBe(409);
    expect((await patch(p, { matchRules: group("in", missing) })).status).toBe(409);
    p = await patch(p, { enabled: true }).then(read<Placement>);
    expect(await getItems(valid)).toEqual([p.id]);
    expect((await request(path, "PUT", { revision: 1, name: g.name, members: { ...g.members, sso_id: [] } })).status).toBe(200);
    expect(await getItems(valid)).toEqual([]);
    expect(await getItems()).toEqual([]);
    expect((await request(`${path}/versions/1/restore`, "POST", { revision: 2 })).status).toBe(200);
    expect(await getItems(valid)).toEqual([p.id]);
    p = await patch(p, { matchRules: { segment: null } }).then(read<Placement>);
    expect(p.matchRules).toEqual({});
    expect((await request(path, "DELETE", { revision: 3 })).status).toBe(200);
    expect(await getItems()).toEqual([p.id]);
  });

  it("applies numeric comparisons and fills the slot after version filtering", async () => {
    expect((await register()).status).toBe(201);
    const a = await campaign(), c = await creative();
    await slot();
    const fallback = await placement(a, c);
    let targeted = await placement(a, c, appId, { priority: 10, matchRules: versionMatch(">") });
    const check = async (version: string | undefined, expected: Placement) => {
      const data = await delivery(appId, version);
      expect(data.items).toMatchObject([{ placementId: expected.id }]);
      expect(data.items[0]).not.toHaveProperty("matchRules");
    };
    for (const [operator, matches] of [
      [">", [false, false, true]],
      ["<", [true, false, false]],
      [">=", [false, true, true]],
      ["<=", [true, true, false]],
      ["==", [false, true, false]],
    ] as const) {
      targeted = await patch(targeted, { matchRules: versionMatch(operator) }).then(read<Placement>);
      for (const [index, version] of ["2.9.0", target, "2.11.0"].entries()) {
        await check(version, matches[index] ? targeted : fallback);
      }
    }
    await check(undefined, fallback);
    await check("2.010.0", fallback);
    await check("2.10.0-beta", fallback);
    await check("9007199254740992.0.0", fallback);
  });

  it("validates target versions by app and preserves unrelated stored rules on patch", async () => {
    expect((await register("second-app")).status).toBe(201);
    const a = await campaign(), c = await creative();
    await slot();
    const fallback = await placement(a, c);
    const create = (matchRules: object) => request(`${scoped()}/placements`, "POST", {
      campaignId: a.id, creativeId: c.id, slotKey: "home", matchRules,
    });
    expect((await create(versionMatch(">="))).status).toBe(400);
    expect((await patch(fallback, { matchRules: versionMatch(">=") })).status).toBe(400);
    expect((await register()).status).toBe(201);
    expect((await create(versionMatch("!="))).status).toBe(400);
    expect((await create({ futureRule: {} })).status).toBe(400);
    expect((await patch(fallback, { matchRules: { futureRule: null } })).status).toBe(400);

    const unknown = { futureRule: { region: "CN" } };
    let targeted = await placement(a, c, appId, { priority: 10, matchRules: versionMatch(">=") });
    await env.API_PLATFORM_DB.prepare("UPDATE ad_placements SET match_rules=? WHERE id=?")
      .bind(JSON.stringify({ ...targeted.matchRules, ...unknown }), targeted.id).run();
    targeted = await patch(targeted, { priority: 11 }).then(read<Placement>);
    expect(targeted.matchRules).toEqual({ ...versionMatch(">="), ...unknown });
    expect((await delivery(appId, target)).items).toMatchObject([{ placementId: fallback.id }]);

    expect((await request(`/api/admin/${appId}/versions/${target}`, "DELETE", { revision: 1 })).status).toBe(200);
    targeted = await patch(targeted, { matchRules: versionMatch("==") }).then(read<Placement>);
    expect(targeted.matchRules).toEqual({ ...versionMatch("=="), ...unknown });
    expect((await patch(targeted, { matchRules: versionMatch("==", "2.11.0") })).status).toBe(400);
    targeted = await patch(targeted, { matchRules: { appVersion: null } }).then(read<Placement>);
    expect(targeted.matchRules).toEqual(unknown);
  });
});
describe("shared ads", () => {
  it("publishes text banners without images and preserves their presentation on update", async () => {
    for (const draft of [
      { presentation: "text", title: "  " },
      { presentation: "text", title: "填写问卷", imageUrl: image },
    ]) {
      expect((await request(`${base}/creatives`, "POST", { name: "文字素材", type: "image", draft })).status).toBe(400);
    }
    const material = await creative({ draft: { presentation: "text", title: "填写问卷", buttonText: "参与", backgroundColor: "0xFFFEFBE9", textColor: "0xFF2F265F" } });
    expect(material.published?.content).toMatchObject({ presentation: "text", imageUrl: null, title: "填写问卷" });
    const updated = await request(`${base}/creatives/${material.id}`, "PATCH", {
      revision: material.revision,
      draft: { title: "问卷即将截止", textColor: "0x80113264" },
    }).then(read<Creative>);
    expect(updated.publishedVersion).toBe(2);
    expect(updated.published?.content).toMatchObject({ presentation: "text", imageUrl: null, title: "问卷即将截止", textColor: "0x80113264" });
    expect(updated.published?.content).not.toHaveProperty("backgroundColor");
    const old = await request(`${base}/creatives/${material.id}/versions/1`).then(read<{ content: AdContent }>);
    expect(old.content).toMatchObject({ presentation: "text", title: "填写问卷", buttonText: "参与", backgroundColor: "0xFFFEFBE9", textColor: "0xFF2F265F" });
    const photo = await creative();
    expect((await request(`${base}/creatives/${photo.id}`, "PATCH", {
      revision: photo.revision,
      draft: { presentation: "text", title: "填写问卷" },
    })).status).toBe(400);
  });

  it("filters materials before pagination and restricts color values to text banners", async () => {
    const text = await creative({ draft: { presentation: "text", title: "填写问卷", backgroundColor: "0xFFFEFBE9" } });
    now = new Date(now.getTime() + 1000);
    const photo = await creative();
    const card = await creative({ type: "card" });
    for (const [material, id] of [["text", text.id], ["image", photo.id], ["card", card.id]]) {
      const list = await request(`${base}/creatives?material=${material}&pageSize=1`).then(read<{ total: number; items: Creative[] }>);
      expect(list.total).toBe(1);
      expect(list.items.map((item) => item.id)).toEqual([id]);
    }
    const banner = await request(`${base}/creatives?slotFormat=banner&pageSize=1&page=2`).then(read<{ total: number; items: Creative[] }>);
    expect(banner.total).toBe(2);
    expect(banner.items.map((item) => item.id)).toEqual([text.id]);
    const carousel = await request(`${base}/creatives?slotFormat=carousel`).then(read<{ total: number; items: Creative[] }>);
    expect(carousel.items.map((item) => item.id)).toEqual([photo.id]);
    for (const draft of [
      { imageUrl: image, textColor: "0x80113264" },
      { presentation: "text", title: "填写问卷", backgroundColor: "#ffffff" },
      { presentation: "text", title: "填写问卷", backgroundColor: "blue" },
      { presentation: "text", title: "填写问卷", textColor: 0xFF113264 },
      { presentation: "text", title: "填写问卷", textColor: "0xFF113264\n" },
    ]) {
      expect((await request(`${base}/creatives`, "POST", { name: "素材", type: "image", draft })).status).toBe(400);
    }
  });

  it("delivers text or image in banner slots and picks a single placement by priority", async () => {
    const textBannerSlotKey = "web-app-text-banner";
    const activity = await campaign();
    const material = await creative({ draft: { presentation: "text", title: "填写问卷", textColor: "0x80113264" } });
    const photo = await creative();
    await slot(undefined, { format: "carousel" });
    await slot("second-app", { slotKey: textBannerSlotKey });
    await slot(undefined, { slotKey: textBannerSlotKey, name: "Web 顶部文字横幅" });
    const textPlacement = {
      campaignId: activity.id, creativeId: material.id, slotKey: textBannerSlotKey, enabled: true,
    };
    expect((await request(`${scoped()}/placements`, "POST", { ...textPlacement, slotKey: "home" })).status).toBe(400);
    const other = await placement(activity, material, "second-app", { slotKey: textBannerSlotKey });
    expect((await request(publicUrl("second-app", textBannerSlotKey)).then(read<{ items: unknown[] }>)).items)
      .toMatchObject([{ placementId: other.id, targetUrl: other.targetUrl }]);
    await placement(activity, photo, undefined, { slotKey: textBannerSlotKey, priority: -1 });
    const first = await placement(activity, material, undefined, { slotKey: textBannerSlotKey, targetUrl: null });
    const second = await placement(activity, material, undefined, {
      slotKey: textBannerSlotKey, targetUrl: "https://example.com/survey", showAdLabel: false,
      priority: 5, startsAt: "2026-10-22T01:00:00Z",
    });
    expect((await request(`${scoped()}/placements/${first.id}`, "PATCH", {
      revision: first.revision, slotKey: "home",
    })).status).toBe(400);

    const url = publicUrl(undefined, textBannerSlotKey);
    const readItems = () => request(url).then(read<{ items: { placementId: string; content: AdContent }[] }>);
    expect((await readItems()).items).toMatchObject([{ placementId: first.id, targetUrl: null }]);
    now = new Date("2026-10-22T01:00:00Z");
    expect((await readItems()).items).toMatchObject([{
      placementId: second.id, targetUrl: "https://example.com/survey", showAdLabel: false,
      content: { presentation: "text", title: "填写问卷", imageUrl: null, textColor: "0x80113264" },
    }]);
    expect((await delivery()).items).toEqual([]);

    const repo = new AdsRepository(env.API_PLATFORM_DB);
    expect(await repo.updatePlacement({ ...second, slotKey: "home" }, now.toISOString())).toBeNull();
    // A mismatched placement already in storage must not be delivered either.
    await env.API_PLATFORM_DB.prepare("UPDATE ad_placements SET slot_key=? WHERE id=?").bind("home", second.id).run();
    expect((await delivery()).items).toEqual([]);
  });

  it("defaults ad labels on and persists per-placement changes in management and delivery", async () => {
    const a = await campaign();
    const c = await creative();
    await slot(undefined, { format: "carousel", maxItems: 3 });
    const visible = await placement(a, c, undefined, { priority: 1 });
    const hidden = await placement(a, c, undefined, { showAdLabel: false });
    expect(visible.showAdLabel).toBe(true);
    expect(hidden.showAdLabel).toBe(false);
    const values = (await delivery()).items;
    expect(values.find((v) => v.creativeId === c.id)?.showAdLabel).toBe(true);
    expect(values.map((v) => v.showAdLabel)).toEqual([true, false]);
    const updated = await request(`${scoped()}/placements/${visible.id}`, "PATCH", {
      revision: visible.revision, showAdLabel: false,
    }).then(read<Placement>);
    const omitted = await request(`${scoped()}/placements/${visible.id}`, "PATCH", {
      revision: updated.revision, priority: 4,
    }).then(read<Placement>);
    expect(omitted.showAdLabel).toBe(false);
    expect((await delivery()).items.every((v) => v.showAdLabel === false)).toBe(true);
    const listed = await request(`${scoped()}/placements`).then(read<{ items: Placement[] }>);
    expect(listed.items.every((v) => v.showAdLabel === false)).toBe(true);
    for (const value of [null, "false", 0]) {
      expect((await request(`${scoped()}/placements/${visible.id}`, "PATCH", {
        revision: omitted.revision, showAdLabel: value,
      })).status).toBe(400);
    }
    await request(`${scoped()}/placements/${visible.id}`, "PATCH", {
      revision: omitted.revision, showAdLabel: true,
    }).then(read<Placement>);
    expect((await delivery()).items.map((v) => v.showAdLabel)).toEqual([true, false]);
  });
  it("filters placements by exact ID while preserving App scope, other filters and pagination", async () => {
    const a = await campaign();
    const c = await creative();
    await slot();
    await slot("second-app");
    const first = await placement(a, c);
    await placement(a, c);
    const foreign = await placement(a, c, "second-app");
    const id = "ADPL-20261024-FE07YD4MC5";
    await env.API_PLATFORM_DB.prepare("UPDATE ad_placements SET id=? WHERE id=?").bind(id, first.id).run();
    const list = (query: string) => request(`${scoped()}/placements?${query}`).then(read<{ items: Placement[]; total: number; page: number }>);

    const matched = await list(`id=${id}&campaignId=${a.id}&creativeId=${c.id}&slotKey=home&enabled=true`);
    expect(matched.total).toBe(1);
    expect(matched.items.map((item) => item.id)).toEqual([id]);
    expect((await list(`id=${encodeURIComponent(`  ${id}  `)}`)).total).toBe(1);
    for (const value of [id.slice(0, -1), id.toLowerCase(), `${id}%`, "missing", foreign.id, "' OR 1=1 --"]) {
      expect(await list(`id=${encodeURIComponent(value)}`)).toMatchObject({ items: [], total: 0 });
    }
    expect(await list(`id=${id}&enabled=false`)).toMatchObject({ items: [], total: 0 });
    expect(await list(`id=${id}&campaignId=missing`)).toMatchObject({ items: [], total: 0 });
    expect(await list(`id=${id}&page=2&pageSize=1`)).toMatchObject({ items: [], total: 1, page: 2 });
    expect((await list("id=%20%20")).total).toBe(2);
    expect((await request(`${scoped()}/placements?id=${"x".repeat(101)}`)).status).toBe(400);
  });
  it("loads only distinct references from the App's existing placements for filters", async () => {
    const a = await campaign({ name: "A 活动", enabled: false });
    const b = await campaign({ name: "B 活动", endsAt: "2020-01-01T00:00:00Z" });
    const c = await creative({ name: "A 素材" });
    const d = await creative({ name: "B 素材" });
    const otherCampaign = await campaign({ name: "其他 App 活动" });
    const otherCreative = await creative({ name: "其他 App 素材" });
    await campaign({ name: "未使用活动" });
    await creative({ name: "未使用素材" });
    await slot();
    await slot("buaa-classhopper", { slotKey: "all", name: "另一广告位" });
    await slot("buaa-classhopper", { slotKey: "unused", name: "未使用广告位" });
    await slot("second-app", { name: "其他 App 首页" });
    await placement(otherCampaign, otherCreative, "second-app");
    const first = await placement(a, c, undefined, { enabled: false });
    const duplicate = await placement(a, c);
    await placement(b, d, undefined, { slotKey: "all" });

    const response = await request(`${scoped()}/placements/filters?enabled=true&campaignId=${b.id}&pageSize=1`);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const filters = placementFiltersSchema.parse(await read(response));
    expect(filters).toEqual({
      campaigns: [{ id: a.id, name: a.name }, { id: b.id, name: b.name }],
      creatives: [{ id: c.id, name: c.name }, { id: d.id, name: d.name }],
      slots: [{ slotKey: "home", name: "首页" }, { slotKey: "all", name: "另一广告位" }]
        .sort((x, y) => x.name < y.name ? -1 : 1),
    });
    expect(await request(`${scoped()}/placements/filters`, "POST").then((r) => r.status)).toBe(405);
    expect(await request(`${scoped("unknown")}/placements/filters`).then((r) => r.status)).toBe(404);
    const deniedApp = createApp();
    expect((await deniedApp.request(`https://example.com${scoped()}/placements/filters`, {}, testEnv)).status).toBe(401);

    await request(`${scoped()}/placements/${first.id}`, "DELETE", { revision: first.revision }).then(read);
    await request(`${scoped()}/placements/${duplicate.id}`, "DELETE", { revision: duplicate.revision }).then(read);
    const afterDelete = await request(`${scoped()}/placements/filters`).then(read);
    expect(afterDelete).toEqual({
      campaigns: [{ id: b.id, name: b.name }],
      creatives: [{ id: d.id, name: d.name }],
      slots: [{ slotKey: "all", name: "另一广告位" }],
    });
    await env.API_PLATFORM_DB.prepare("DELETE FROM ad_placements WHERE app_id=?").bind("buaa-classhopper").run();
    expect(await request(`${scoped()}/placements/filters`).then(read)).toEqual({ campaigns: [], creatives: [], slots: [] });
    expect(await request(`${scoped("second-app")}/placements/filters`).then(read)).toEqual({
      campaigns: [{ id: otherCampaign.id, name: otherCampaign.name }],
      creatives: [{ id: otherCreative.id, name: otherCreative.name }],
      slots: [{ slotKey: "home", name: "其他 App 首页" }],
    });
  });
  it("publishes on create and save across Apps, and retains immutable history", async () => {
    const a = await campaign();
    let c = await creative();
    for (const appId of apps.map((a) => a.id)) {
      await slot(appId);
      await placement(a, c, appId);
    }
    expect((await delivery()).items[0]).toMatchObject({
      publishedVersion: 1,
      targetUrl: "buaa-classhopper://annoucement/ANNC-1",
      content: { title: "原始素材" },
    });
    c = await request(`${base}/creatives/${c.id}`, "PATCH", {
      revision: c.revision,
      draft: { ...c.draft, title: "新内容" },
    }).then(read<Creative>);
    for (const appId of apps.map((a) => a.id))
      expect((await delivery(appId)).items[0]).toMatchObject({
        publishedVersion: 2,
        content: { title: "新内容" },
      });
    const renamed = await request(`${base}/creatives/${c.id}`, "PATCH", {
      revision: c.revision, name: "仅改名称",
    }).then(read<Creative>);
    expect(renamed.publishedVersion).toBe(2);
    expect(renamed.revision).toBe(c.revision + 1);
    const old = await request(`${base}/creatives/${c.id}/versions/1`).then(
      read<{ content: { title: string } }>,
    );
    expect(old.content.title).toBe("原始素材");
    const history = await request(`${base}/creatives/${c.id}/versions`).then(
      read<{ total: number }>,
    );
    expect(history.total).toBe(2);
    expect(JSON.stringify(await delivery())).not.toMatch(
      /draft|revision|notes|publishedAt/,
    );
    expect((await request(publicUrl())).headers.get("Cache-Control")).toBe(
      "no-store",
    );
  });
  it("publishes a legacy unpublished creative on its next save", async () => {
    const content = { imageUrl: image, title: "旧素材", description: "", buttonText: "" };
    await env.API_PLATFORM_DB.prepare(
      "INSERT INTO ad_creatives(id,name,type,draft,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    ).bind("legacy-creative", "旧素材", "image", JSON.stringify(content), now.toISOString(), now.toISOString()).run();
    const saved = await request(`${base}/creatives/legacy-creative`, "PATCH", {
      revision: 1, name: "旧素材",
    }).then(read<Creative>);
    expect(saved).toMatchObject({ revision: 2, publishedVersion: 1, draft: content, published: { content } });
  });
  it("saves and publishes atomically under stale/concurrent revisions", async () => {
    const c = await creative();
    const results = await Promise.all([
      request(`${base}/creatives/${c.id}`, "PATCH", {
        revision: 1, draft: { ...c.draft, title: "并发 A" },
      }),
      request(`${base}/creatives/${c.id}`, "PATCH", {
        revision: 1, draft: { ...c.draft, title: "并发 B" },
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const repo = new AdsRepository(env.API_PLATFORM_DB);
    const saved = (await repo.creative(c.id))!;
    expect(saved.revision).toBe(2);
    expect(saved.publishedVersion).toBe(2);
    expect(saved.published!.content).toEqual(saved.draft);
    expect((await repo.versions(c.id, { page: 1, pageSize: 20 })).total).toBe(2);
    expect(await repo.updateCreative({ ...c, draft: { ...c.draft, title: "过期保存" } }, now.toISOString())).toBeNull();
    expect((await repo.versions(c.id, { page: 1, pageSize: 20 })).total).toBe(2);
  });
  it("rolls content, revision and snapshot back when saving fails", async () => {
    const repo = new AdsRepository(env.API_PLATFORM_DB);
    const c = await creative();
    await env.API_PLATFORM_DB.prepare(`CREATE TRIGGER fail_creative_update BEFORE UPDATE ON ad_creatives
      BEGIN SELECT RAISE(ABORT, 'forced save failure'); END`).run();
    try {
      await expect(repo.updateCreative({ ...c, name: "失败名称", draft: { ...c.draft, title: "失败内容" } }, now.toISOString())).rejects.toThrow();
      expect(await repo.creative(c.id)).toEqual(c);
      expect((await repo.versions(c.id, { page: 1, pageSize: 20 })).total).toBe(1);
    } finally {
      await env.API_PLATFORM_DB.prepare("DROP TRIGGER fail_creative_update").run();
    }
    await env.API_PLATFORM_DB.prepare(`CREATE TRIGGER fail_creative_version BEFORE INSERT ON ad_creative_versions
      BEGIN SELECT RAISE(ABORT, 'forced create failure'); END`).run();
    try {
      await expect(repo.createCreative({ name: "失败创建", type: "image", draft: c.draft }, now.toISOString())).rejects.toThrow();
      expect((await repo.creatives({ page: 1, pageSize: 20 })).total).toBe(1);
    } finally {
      await env.API_PLATFORM_DB.prepare("DROP TRIGGER fail_creative_version").run();
    }
  });
  it("uses intersecting inclusive-start/exclusive-end schedules and stable priority ordering", async () => {
    const a = await campaign({
      startsAt: "2026-10-22T00:00:00Z",
      endsAt: "2026-10-23T00:00:00Z",
    });
    const c = await creative();
    await slot("buaa-classhopper", {
      format: "carousel",
      maxItems: 2,
    });
    const first = await placement(a, c, undefined, {
      priority: 1,
      targetUrl: null,
    });
    now = new Date("2026-10-22T00:00:01Z");
    const second = await placement(a, c, undefined, { priority: 1 });
    const high = await placement(a, c, undefined, {
      priority: 9,
      startsAt: "2026-10-22T01:00:00Z",
      endsAt: "2026-10-22T02:00:00Z",
    });
    const ids = async () =>
      (
        await request(publicUrl()).then(
          read<{ items: { placementId: string }[] }>,
        )
      ).items.map((i) => i.placementId);
    expect(await ids()).toEqual([first.id, second.id]);
    now = new Date("2026-10-22T01:00:00Z");
    expect(await ids()).toEqual([high.id, first.id]);
    now = new Date("2026-10-22T02:00:00Z");
    expect(await ids()).toEqual([first.id, second.id]);
    now = new Date("2026-10-23T00:00:00Z");
    expect(await ids()).toEqual([]);
    expect(
      (
        await request(`${base}/campaigns/${a.id}`, "PATCH", {
          revision: a.revision,
          startsAt: "2026-10-24T00:00:00Z",
        })
      ).status,
    ).toBe(400);
  });
  it("changes an unused slot format and resets limits while preserving immutable keys and revisions", async () => {
    const s = await slot();
    const path = `${scoped()}/slots/home`;
    const carousel = await request(path, "PATCH", { revision: s.revision, format: "carousel" }).then(read<AdSlot>);
    expect(carousel).toMatchObject({ format: "carousel", maxItems: 5, revision: 2 });
    expect((await request(path, "PATCH", { revision: 1, format: "card" })).status).toBe(409);
    expect((await request(path, "PATCH", { revision: 2, format: "invalid" })).status).toBe(400);
    expect((await request(path, "PATCH", { revision: 2, slotKey: "other" })).status).toBe(400);
    expect((await request(path, "PATCH", { revision: 2, format: "banner", maxItems: 2 })).status).toBe(400);
    const card = await request(path, "PATCH", { revision: 2, format: "card" }).then(read<AdSlot>);
    expect(card).toMatchObject({ format: "card", maxItems: 1, revision: 3 });
    const splash = await request(path, "PATCH", { revision: 3, format: "splash" }).then(read<AdSlot>);
    expect(splash.format).toBe("splash");
    const custom = await request(path, "PATCH", { revision: 4, format: "carousel", maxItems: 8 }).then(read<AdSlot>);
    expect(custom.maxItems).toBe(8);
  });
  it("blocks format changes with paused placements, allows other edits and unlocks after deletion", async () => {
    const a = await campaign({ enabled: false });
    const c = await creative();
    await slot();
    const p = await placement(a, c, undefined, { enabled: false });
    const path = `${scoped()}/slots/home`;
    const blocked = await request(path, "PATCH", { revision: 1, format: "carousel" });
    expect(blocked.status).toBe(409);
    expect((await blocked.json() as { msg: string }).msg).toBe("广告位已有投放，不能修改展示形式");
    const renamed = await request(path, "PATCH", { revision: 1, name: "新名称", format: "banner" }).then(read<AdSlot>);
    expect(renamed).toMatchObject({ name: "新名称", format: "banner", revision: 2 });
    await request(`${scoped()}/placements/${p.id}`, "DELETE", { revision: p.revision }).then(read);
    expect((await request(path, "PATCH", { revision: 2, format: "carousel" }).then(read<AdSlot>)).format).toBe("carousel");
  });
  it("guards format changes in the write statement and scopes placement references to the App", async () => {
    const a = await campaign();
    const c = await creative();
    const original = await slot();
    await slot("second-app");
    await placement(a, c, "second-app");
    const repo = new AdsRepository(env.API_PLATFORM_DB);
    const updated = await repo.updateSlot({ ...original, format: "carousel", maxItems: 3 }, now.toISOString());
    expect(updated?.format).toBe("carousel");
    // A placement appears after the editor read the slot; its revision is unchanged.
    await placement(a, c);
    expect(await repo.updateSlot({ ...updated!, format: "card", maxItems: 1 }, now.toISOString())).toBeNull();
    expect(await repo.slot("buaa-classhopper", "home")).toMatchObject({ format: "carousel", maxItems: 3, revision: 2 });
  });
  it("protects references, immutable fields and App isolation", async () => {
    const a = await campaign();
    const c = await creative();
    await slot();
    const input = {
      campaignId: a.id,
      creativeId: c.id,
      slotKey: "home",
      enabled: true,
    };
    const p = await request(`${scoped()}/placements`, "POST", input).then(read<Placement>);
    expect(
      (
        await request(`${base}/creatives/${c.id}`, "DELETE", {
          revision: c.revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(`${base}/campaigns/${a.id}`, "DELETE", {
          revision: a.revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (await request(`${scoped()}/slots/home`, "DELETE", { revision: 1 }))
        .status,
    ).toBe(409);
    expect(
      (await request(`${scoped("second-app")}/placements/${p.id}`)).status,
    ).toBe(404);
    expect(
      (
        await request(`${scoped("second-app")}/placements/${p.id}`, "PATCH", {
          revision: 1,
          enabled: false,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(`${base}/creatives/${c.id}`, "PATCH", {
          revision: 1,
          type: "card",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(`${scoped()}/slots/home`, "PATCH", {
          revision: 1,
          format: "card",
        })
      ).status,
    ).toBe(409);
    await slot("second-app", { format: "card" });
    expect(
      (
        await request(`${scoped("second-app")}/placements`, "POST", {
          ...input,
          enabled: false,
        })
      ).status,
    ).toBe(400);
    expect((await request(publicUrl("unknown"))).status).toBe(404);
    expect((await request(publicUrl(undefined, "missing"))).status).toBe(404);
    await request(`${scoped()}/placements/${p.id}`, "DELETE", {
      revision: 1,
    }).then(read);
    expect((await request(`${base}/creatives/${c.id}`, "DELETE", { revision: 2 })).status).toBe(409);
    await request(`${base}/creatives/${c.id}`, "DELETE", { revision: 1 }).then(read);
    expect((await request(`${base}/creatives/${c.id}`)).status).toBe(404);
    expect((await new AdsRepository(env.API_PLATFORM_DB).versions(c.id, { page: 1, pageSize: 20 })).total).toBe(0);
  });
  it("requires Access, validates saves and preserves omitted PATCH fields", async () => {
    expect(campaignPatchSchema.parse({ revision: 1, name: "new" })).toEqual({
      revision: 1,
      name: "new",
    });
    const unauth = createApp();
    expect(
      (
        await unauth.request(
          `https://example.com${base}/creatives`,
          undefined,
          testEnv,
        )
      ).status,
    ).toBe(401);
    for (const input of [
      { type: "image", draft: {} },
      { type: "card", draft: { imageUrl: image } },
    ]) {
      expect((await request(`${base}/creatives`, "POST", { name: "无效素材", ...input })).status).toBe(400);
    }
    const c = await creative({ type: "card" });
    expect((await request(`${base}/creatives/${c.id}`, "PATCH", {
      revision: c.revision, draft: { imageUrl: image },
    })).status).toBe(400);
    expect(await request(`${base}/creatives/${c.id}`).then(read<Creative>)).toEqual(c);
    expect(
      (
        await request(`${base}/creatives`, "POST", {
          name: "bad",
          type: "image",
          draft: { imageUrl: "https://external.com/a.png" },
        })
      ).status,
    ).toBe(400);
    const a = await campaign();
    const updated = await request(`${base}/campaigns/${a.id}`, "PATCH", {
      revision: a.revision,
      name: "renamed",
    }).then(read<Campaign>);
    expect(updated.enabled).toBe(true);
    expect(
      (
        await request(`${base}/campaigns/${a.id}`, "PATCH", {
          revision: a.revision,
          name: "stale",
        })
      ).status,
    ).toBe(409);

  });
});
describe("ads API boundaries", () => {
  it("supports underscored App and slot keys through management and public delivery", async () => {
    const appId = "snake_app";
    const slotKey = "announcement_top-banner";
    const instance = createApp(
      async () => ({ subject: "admin", email: "admin@test.com" }),
      () => now,
      defineApps([{ id: appId, name: "Snake" }]),
    );
    const call = async (path: string, method = "GET", body?: unknown) => instance.request(
      `https://example.com${path}`,
      { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) },
      testEnv,
    );
    const a = await campaign();
    const c = await creative();
    const slotPath = `${scoped(appId)}/slots/${slotKey}`;
    const created = await call(`${scoped(appId)}/slots`, "POST", {
      slotKey, name: "公告顶部", format: "banner",
    }).then(read<AdSlot>);
    expect(created.slotKey).toBe(slotKey);
    expect((await call(slotPath).then(read<AdSlot>)).slotKey).toBe(slotKey);
    await call(slotPath, "PATCH", { name: "公告广告", revision: 1 }).then(read);
    const p = await call(`${scoped(appId)}/placements`, "POST", {
      campaignId: a.id, creativeId: c.id, slotKey, enabled: true,
    }).then(read<Placement>);
    await call(`${scoped(appId)}/placements/${p.id}`, "PATCH", { slotKey, revision: 1 }).then(read);
    const listed = await call(`${scoped(appId)}/placements?slotKey=${slotKey}`).then(read<{ total: number; items: Placement[] }>);
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.slotKey).toBe(slotKey);
    const delivered = await call(publicUrl(appId, slotKey)).then(read<{ slotKey: string; items: { placementId: string }[] }>);
    expect(delivered.slotKey).toBe(slotKey);
    expect(delivered.items[0]?.placementId).toBe(p.id);
    await call(`${scoped(appId)}/placements/${p.id}`, "DELETE", { revision: 2 }).then(read);
    await call(slotPath, "DELETE", { revision: 2 }).then(read);
    expect((await call(publicUrl(appId, slotKey))).status).toBe(404);
  });
  it("treats slots as always available and rejects removed enabled fields", async () => {
    const a = await campaign();
    const c = await creative();
    const s = await slot();
    expect(s).not.toHaveProperty("enabled");
    expect(c).not.toHaveProperty("enabled");
    expect((await env.API_PLATFORM_DB.prepare("PRAGMA table_info(ad_slots)").all<{ name: string }>()).results.map((r) => r.name)).not.toContain("enabled");
    await placement(a, c);
    expect((await delivery()).items).toHaveLength(1);
    const list = await request(`${scoped()}/slots?enabled=false`).then(read<{ items: AdSlot[] }>);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty("enabled");
    for (const [path, method, body] of [
      [`${scoped()}/slots`, "POST", { slotKey: "other", name: "广告位", format: "banner", enabled: false }],
      [`${scoped()}/slots/home`, "PATCH", { revision: 1, enabled: false }],
      [`${base}/creatives/${c.id}`, "PATCH", { revision: 1, enabled: false }],
    ] as const) {
      expect((await request(path, method, body)).status).toBe(400);
    }
  });
  it("continues rejecting reserved slot keys and URL path separators", async () => {
    for (const slotKey of ["new", "bad/key", "bad key", "../slot"]) {
      expect((await request(`${scoped()}/slots`, "POST", {
        slotKey, name: "无效广告位", format: "banner",
      })).status).toBe(400);
    }
  });
  it("rejects malformed bodies and invalid slot sizes, and allows paused delivery to resume", async () => {
    const malformed = await app.request(
      `https://example.com${base}/campaigns`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      },
      testEnv,
    );
    expect(malformed.status).toBe(400);
    expect(
      (
        await request(`${scoped()}/slots`, "POST", {
          slotKey: "bad",
          name: "bad",
          format: "banner",
          maxItems: 2,
        })
      ).status,
    ).toBe(400);
    const a = await campaign();
    const c = await creative();
    await slot();
    const p = await placement(a, c);
    expect(
      (
        await request(`${base}/creatives/${c.id}`, "DELETE", {
          revision: c.revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (await request(`${base}/creatives/${c.id}/versions/99`)).status,
    ).toBe(404);
    expect(
      (
        await request(`${scoped()}/slots`, "POST", {
          slotKey: "home",
          name: "duplicate",
          format: "splash",
        })
      ).status,
    ).toBe(409);
    await request(`${base}/campaigns/${a.id}`, "PATCH", {
      revision: 1,
      enabled: false,
    }).then(read);
    expect((await delivery()).items).toEqual([]);
    await request(`${base}/campaigns/${a.id}`, "PATCH", {
      revision: 2,
      enabled: true,
    }).then(read);
    expect((await delivery()).items).toHaveLength(1);
    await request(`${scoped()}/placements/${p.id}`, "PATCH", {
      revision: 1,
      enabled: false,
    }).then(read);
    expect((await delivery()).items).toEqual([]);
    const refs = await request(
      `${base}/campaigns/${a.id}/placements?enabled=false`,
    ).then(read<{ total: number }>);
    expect(refs.total).toBe(1);
  });
});
describe("click URLs", () => {
  it.each([
    "http://example.com/a",
    "https://example.com/a?q=1#x",
    "buaa-classhopper://annoucement/ANNC-1",
    null,
  ])("accepts and preserves %s", (url) =>
    expect(targetUrlSchema.parse(url)).toBe(url),
  );
  it.each([
    "/relative",
    "//example.com",
    "https://a:b@example.com",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/plain,a",
    "file:///tmp/a",
    "blob:https://a/b",
    "vbscript:x",
    "https://exa\nmple.com",
    " https://example.com",
    "https://example.com/\u0085",
  ])("rejects %s", (url) =>
    expect(targetUrlSchema.safeParse(url).success).toBe(false),
  );
});
