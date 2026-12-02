import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { ApiError } from "../../http/errors";
import { errorResponse, methodNotAllowed, successResponse } from "../../http/response";
import { verifySsoRequest, type SsoVerifier } from "../../http/sso-auth";
import type { AppEnv } from "../../http/types";
import { jsonBody, parseInput } from "../../http/validation";
import { matchesMembers, pageQuerySchema } from "../segments/schema";
import { createSegmentService } from "../segments/service";
import { FeatureFlagRepository } from "./repository";
import { createFlagSchema, deleteFlagSchema, featureKeySchema, updateFlagSchema } from "./schema";

function flagRoutes() {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (context, next) => {
    await next();
    context.header("Cache-Control", "no-store");
  });
  return routes;
}

function repository(context: Context<AppEnv>, appId: string) {
  if (!context.env.API_PLATFORM_DB) throw new ApiError("平台存储尚未配置", 503);
  return new FeatureFlagRepository(context.env.API_PLATFORM_DB, appId);
}

export function createUserFeatureFlagRoutes(appId: string, now: () => Date, verifySso: SsoVerifier = verifySsoRequest) {
  const routes = flagRoutes();
  routes.get("/", async (context) => {
    if (Object.keys(context.req.query()).length) throw new ApiError("功能查询不接受请求参数", 400);
    const request = context.req.raw;
    const identity = request.headers.has("Authorization")
      ? await verifySso(request, context.env.SSO_ISSUER, appId)
      : undefined;
    const repo = repository(context, appId);
    if (!identity) return successResponse("获取成功", await repo.fullKeys());

    const flags = await repo.targets();
    const targets = flags.flatMap(({ mode, segmentIds }) => mode === "gray" ? segmentIds : []);
    const matched = new Set<string>();
    if (targets.length) {
      const { API_PLATFORM_DB: db, API_PLATFORM_KV: kv } = context.env;
      if (!kv) throw new ApiError("平台存储尚未配置", 503);
      const segments = await createSegmentService(db, kv, now).load(targets);
      for (const { id, members } of segments) {
        if (matchesMembers(members, { sso_id: identity.userId })) matched.add(id);
      }
    }
    const keys = flags.filter(({ mode, segmentIds }) => mode === "full" || segmentIds.some((id) => matched.has(id)))
      .map(({ key }) => key);
    return successResponse("获取成功", keys);
  });
  routes.all("/", () => methodNotAllowed("GET"));
  return routes;
}

export function createAdminFeatureFlagRoutes(appId: string) {
  const routes = flagRoutes();
  routes.use("*", bodyLimit({ maxSize: 16 * 1024, onError: () => errorResponse("请求体过大", 413) }));

  const audit = (context: Context<AppEnv>, action: string, key: string) => {
    console.log(JSON.stringify({ message: "feature flag changed", appId, action, key, actorSubject: context.get("accessIdentity").subject }));
  };
  routes.get("/", async (context) => successResponse("获取成功", await repository(context, appId).list(parseInput(pageQuerySchema, context.req.query()))));
  routes.post("/", async (context) => {
    const { key, ...fields } = parseInput(createFlagSchema, await jsonBody(context));
    const flag = await repository(context, appId).save(key, fields);
    audit(context, "create", key);
    return successResponse("功能已创建", flag, 201);
  });
  routes.get("/:key", async (context) => {
    const key = parseInput(featureKeySchema, context.req.param("key"));
    const flag = await repository(context, appId).get(key);
    if (!flag) throw new ApiError("功能不存在", 404);
    return successResponse("获取成功", flag);
  });
  routes.put("/:key", async (context) => {
    const key = parseInput(featureKeySchema, context.req.param("key"));
    const { revision, ...fields } = parseInput(updateFlagSchema, await jsonBody(context));
    const flag = await repository(context, appId).save(key, fields, revision);
    audit(context, "update", key);
    return successResponse("功能已保存", flag);
  });
  routes.delete("/:key", async (context) => {
    const key = parseInput(featureKeySchema, context.req.param("key"));
    const { revision } = parseInput(deleteFlagSchema, await jsonBody(context));
    await repository(context, appId).delete(key, revision);
    audit(context, "delete", key);
    return successResponse("功能已删除", null);
  });
  routes.all("/", () => methodNotAllowed("GET, POST"));
  routes.all("/:key", () => methodNotAllowed("GET, PUT, DELETE"));
  return routes;
}
